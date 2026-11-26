import { Link } from 'react-router-dom'
import Icon from '../components/Icon'

/** Shown if someone navigates to a page their role cannot use. The backend also refuses the data. */
export default function AccessDenied() {
  return (
    <div className="page page-narrow">
      <div className="empty-state">
        <div className="empty-icon">
          <Icon name="lock" size={28} />
        </div>
        <h2>This page is for the salon owner</h2>
        <p>Your account does not have permission to open it. If you need it for your work, please ask the owner.</p>
        <div className="form-actions center">
          <Link to="/" className="btn btn-primary">Back to dashboard</Link>
        </div>
      </div>
    </div>
  )
}
