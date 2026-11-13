/**
 * Link to an uploaded file. Files are not public: the click fetches the file
 * from /api/files with the login token and opens it in a new tab.
 */
import { fileLinkProps } from '../lib/files';

export default function FileLink({ url, label }) {
  if (!url) {
    return <span className="text-red-500 text-sm">Not uploaded</span>;
  }
  return (
    <a {...fileLinkProps(url)} className="text-blue-600 text-xs hover:underline">
      View {label}
    </a>
  );
}
