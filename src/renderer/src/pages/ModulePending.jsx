import Icon from '../components/Icon'

/**
 * Shown for modules not built yet. Deliberately shows no sample/fake records.
 */
export default function ModulePending({ item }) {
  return (
    <div className="page">
      <div className="empty-state">
        <div className="empty-icon">
          <Icon name={item.icon} size={28} />
        </div>
        <h2>{item.label}</h2>
        <p>This module is scheduled for development in Phase {item.phase}.</p>
      </div>
    </div>
  )
}
