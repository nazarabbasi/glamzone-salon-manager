// Glamzone fingerprint matcher helper.
//
// A small, separate process started by Glamzone's main process. It talks only through stdin/stdout
// (one JSON object per line), has no network or file access of its own, and never writes anything to
// disk. Fingerprint templates live only in this process's memory while Glamzone is running.
//
// Engine: SourceAFIS for Java 3.18.1 (Apache-2.0), pinned. Images arrive as 8-bit grey pixels at
// 700 ppi (what HID's capture pipeline delivers for the DigitalPersona 4500 — see
// docs/fingerprint-attendance.md). Images are never stored; templates cannot be rebuilt later.
//
// Requests:
//   {"id":1,"op":"ping"}                                              -> {"id":1,"ok":true,"engine":"sourceafis-3.18.1-java"}
//   {"id":2,"op":"extract","w":W,"h":H,"dpi":700,"pixels":"<b64>"}    -> {"id":2,"ok":true,"template":"<b64>","bytes":N}
//   {"id":3,"op":"gallery","entries":[{"key":"..","template":".."}]} -> {"id":3,"ok":true,"size":N}  (replaces the gallery)
//   {"id":4,"op":"identify","probe":"<b64>"}                          -> {"id":4,"ok":true,"scores":[{"key":"..","score":S}, …]} best first
//   {"id":5,"op":"match","a":"<b64>","b":"<b64>"}                     -> {"id":5,"ok":true,"score":S}
//   {"id":6,"op":"clear"}                                             -> {"id":6,"ok":true}
// Every response also carries "ms" (processing time). Errors: {"id":..,"ok":false,"error":".."}.
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.machinezoo.sourceafis.FingerprintImage;
import com.machinezoo.sourceafis.FingerprintImageOptions;
import com.machinezoo.sourceafis.FingerprintMatcher;
import com.machinezoo.sourceafis.FingerprintTemplate;
import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class AfisHelper {
    static final String ENGINE = "sourceafis-3.18.1-java";
    static final int MAX_LINE = 8 * 1024 * 1024;      // generous: a gallery of a few hundred templates
    static final int MAX_SIDE = 2000;                 // pixels per side
    static final int MAX_GALLERY = 5000;
    static final Map<String, FingerprintTemplate> gallery = new LinkedHashMap<>();

    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8), 1 << 16);
        PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
        out.println("{\"ready\":true,\"engine\":\"" + ENGINE + "\"}");
        String line;
        while ((line = in.readLine()) != null) {
            JsonObject res = new JsonObject();
            long t0 = System.nanoTime();
            try {
                if (line.length() > MAX_LINE) throw new IllegalArgumentException("request too large");
                JsonObject req = JsonParser.parseString(line).getAsJsonObject();
                if (req.has("id")) res.add("id", req.get("id"));
                String op = req.get("op").getAsString();
                switch (op) {
                    case "ping":
                        res.addProperty("engine", ENGINE);
                        break;
                    case "extract": {
                        int w = req.get("w").getAsInt(), h = req.get("h").getAsInt();
                        double dpi = req.get("dpi").getAsDouble();
                        if (w < 16 || h < 16 || w > MAX_SIDE || h > MAX_SIDE) throw new IllegalArgumentException("bad image size");
                        if (dpi < 200 || dpi > 2000) throw new IllegalArgumentException("bad dpi");
                        byte[] px = Base64.getDecoder().decode(req.get("pixels").getAsString());
                        if (px.length != w * h) throw new IllegalArgumentException("pixel count does not match size");
                        FingerprintImage img = new FingerprintImage(w, h, px, new FingerprintImageOptions().dpi(dpi));
                        Arrays.fill(px, (byte) 0);
                        byte[] t = new FingerprintTemplate(img).toByteArray();
                        res.addProperty("template", Base64.getEncoder().encodeToString(t));
                        res.addProperty("bytes", t.length);
                        Arrays.fill(t, (byte) 0);
                        break;
                    }
                    case "gallery": {
                        JsonArray entries = req.get("entries").getAsJsonArray();
                        if (entries.size() > MAX_GALLERY) throw new IllegalArgumentException("gallery too large");
                        Map<String, FingerprintTemplate> next = new LinkedHashMap<>();
                        for (JsonElement e : entries) {
                            JsonObject o = e.getAsJsonObject();
                            next.put(o.get("key").getAsString(), new FingerprintTemplate(Base64.getDecoder().decode(o.get("template").getAsString())));
                        }
                        gallery.clear();
                        gallery.putAll(next);
                        res.addProperty("size", gallery.size());
                        break;
                    }
                    case "identify": {
                        FingerprintMatcher m = new FingerprintMatcher(new FingerprintTemplate(Base64.getDecoder().decode(req.get("probe").getAsString())));
                        List<Map.Entry<String, Double>> scores = new ArrayList<>(gallery.size());
                        for (Map.Entry<String, FingerprintTemplate> e : gallery.entrySet()) scores.add(Map.entry(e.getKey(), m.match(e.getValue())));
                        scores.sort((a, b) -> Double.compare(b.getValue(), a.getValue()));
                        JsonArray arr = new JsonArray();
                        for (Map.Entry<String, Double> s : scores) {
                            JsonObject o = new JsonObject();
                            o.addProperty("key", s.getKey());
                            o.addProperty("score", Math.round(s.getValue() * 100) / 100.0);
                            arr.add(o);
                        }
                        res.add("scores", arr);
                        break;
                    }
                    case "match": {
                        FingerprintTemplate a = new FingerprintTemplate(Base64.getDecoder().decode(req.get("a").getAsString()));
                        FingerprintTemplate b = new FingerprintTemplate(Base64.getDecoder().decode(req.get("b").getAsString()));
                        res.addProperty("score", Math.round(new FingerprintMatcher(a).match(b) * 100) / 100.0);
                        break;
                    }
                    case "clear":
                        gallery.clear();
                        break;
                    default:
                        throw new IllegalArgumentException("unknown op");
                }
                res.addProperty("ok", true);
            } catch (Exception ex) {
                res.addProperty("ok", false);
                // Never echo request content back; only the kind of problem.
                res.addProperty("error", ex.getClass().getSimpleName() + (ex.getMessage() != null && ex.getMessage().length() < 120 ? ": " + ex.getMessage() : ""));
            }
            res.addProperty("ms", Math.round((System.nanoTime() - t0) / 10000.0) / 100.0);
            out.println(res.toString());
        }
    }
}
