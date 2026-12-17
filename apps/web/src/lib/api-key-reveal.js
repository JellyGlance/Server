/**
 * Helpers for showing and copying API keys, including over plain HTTP
 * where browsers block navigator.clipboard (issue #501).
 */

/** The key in `after` that was not in `before`, or null. POST /api/keys returns the whole list. */
export function findNewKey(before = [], after = []) {
  const known = new Set(before.map((item) => item?.key));
  return after.find((item) => item?.key && !known.has(item.key)) || null;
}

/**
 * Copy text with the async clipboard API on secure origins, falling back to
 * a hidden textarea and execCommand("copy"). Resolves false when both fail,
 * so the caller can show the value for a manual copy instead.
 */
export async function copyText(text) {
  if (!text) return false;

  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection based copy below.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);

  try {
    return document.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}
