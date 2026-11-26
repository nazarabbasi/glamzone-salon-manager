/** Sub-navigation shared by the inventory screens. */
import { NavLink } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'

export default function InventoryTabs() {
  const { can } = useAuth()
  const tab = ({ isActive }) => `tab${isActive ? ' active' : ''}`
  return (
    <div className="tabs">
      <NavLink to="/inventory" end className={tab}>Products</NavLink>
      <NavLink to="/inventory/movements" className={tab}>Stock history</NavLink>
      {can('finance.view') && <NavLink to="/inventory/receipts" className={tab}>Receipts &amp; costs</NavLink>}
    </div>
  )
}
