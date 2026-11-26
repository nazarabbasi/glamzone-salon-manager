/**
 * Activity log fingerprint chain (tamper evidence).
 *
 * Every activity record written by Glamzone carries two SHA-256 fingerprints:
 *   prev_hash  the fingerprint of the record before it
 *   row_hash   the fingerprint of this record's own content + prev_hash
 * Changing, removing, inserting or moving a record outside Glamzone breaks the chain, and
 * "Verify activity log" reports where.
 *
 * Records written before the chain existed are not rewritten: migration 009 adds one
 * "chain started" record holding block digests of all earlier records, so changes to old
 * records are detected too (located to a block of LEGACY_BLOCK records).
 *
 * This is tamper EVIDENCE, not absolute protection: someone with direct access to the
 * database file who knows this scheme could rebuild the whole chain.
 *
 * THE FORMAT BELOW IS PERMANENT (version 1). Changing it would make every existing record
 * fail verification. A new format would need a new version tag and a new chain start.
 */
import { createHash } from 'node:crypto'

export const CHAIN_VERSION = 'glamzone-audit-v1'
export const LEGACY_BLOCK = 100
export const CHAIN_START_ACTION = 'audit.chain_started'

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/** The exact stored values of a record, in a fixed order. */
function canonical(row) {
  return JSON.stringify([
    row.id,
    row.user_id ?? null,
    row.username ?? null,
    row.action,
    row.entity_type ?? null,
    row.entity_id ?? null,
    row.details ?? null,
    row.created_at
  ])
}

/** Fingerprint of one chained record (its content plus the previous fingerprint). */
export function rowHash(row, prevHash) {
  return sha256(`${CHAIN_VERSION}\n${prevHash}\n${canonical(row)}`)
}

/** Digest of a run of pre-chain records (content only, in id order). */
export function legacyDigest(rows) {
  const h = createHash('sha256').update(`${CHAIN_VERSION}-legacy\n`, 'utf8')
  for (const r of rows) h.update(canonical(r) + '\n', 'utf8')
  return h.digest('hex')
}

/** Split pre-chain records into blocks of LEGACY_BLOCK with their digests. */
export function legacyBlocks(rows) {
  const blocks = []
  for (let i = 0; i < rows.length; i += LEGACY_BLOCK) {
    const part = rows.slice(i, i + LEGACY_BLOCK)
    blocks.push({ firstId: part[0].id, lastId: part.at(-1).id, count: part.length, digest: legacyDigest(part) })
  }
  return blocks
}

/** Fingerprint linking the chain start to all earlier records. */
export const genesisHash = (blocks) => sha256(`${CHAIN_VERSION}-genesis\n${blocks.map((b) => b.digest).join('\n')}`)
