// Uploaded files are not public. They are fetched from /api/files/:name with the
// session cookie, then shown in a new tab from a local blob URL.
import api from '../api/axios';

/** File name part of a stored upload path ("/uploads/x.pdf" → "x.pdf"). */
const fileName = (path) => String(path || '').split('/').pop();

/** API path of an uploaded file, for display in href (the click handler does the real work). */
export const fileHref = (path) => {
  if (!path) return null;
  const p = String(path);
  if (p.startsWith('http')) return p;
  return `${api.defaults.baseURL.replace(/\/$/, '')}/files/${encodeURIComponent(fileName(p))}`;
};

/** Open an uploaded file in a new tab. Call it from a click, so the tab is not blocked. */
export async function openFile(path) {
  if (!path) return;
  const p = String(path);
  if (p.startsWith('http')) {
    window.open(p, '_blank', 'noopener,noreferrer');
    return;
  }
  // Open the tab now, inside the click, then load the file into it.
  const win = window.open('', '_blank');
  if (win) win.document.title = 'Opening file…';
  try {
    const res = await api.get(`/files/${encodeURIComponent(fileName(p))}`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data);
    if (win) win.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    const msg = err?.response?.status === 404
      ? 'This file was not found, or you do not have access to it.'
      : 'Could not open the file. Please try again.';
    if (win) win.document.body.textContent = msg;
    else window.alert(msg);
  }
}

/** Props for an <a> that opens an uploaded file: <a {...fileLinkProps(url)}>. */
export const fileLinkProps = (path) => ({
  href: fileHref(path) || '#',
  onClick: (e) => {
    // A plain link cannot send the login token, so every click fetches the file instead.
    e.preventDefault();
    openFile(path);
  },
});
