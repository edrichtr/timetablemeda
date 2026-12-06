const responderPattern = /^https:\/\/docs\.google\.com\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+\/viewform(?:\?([^\s#]*))?$/;

export function checklistResponderUrl(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(responderPattern);
  if (!match) return null;
  const path = match[0].split('?')[0];
  const key = (match[1] || '').match(/(?:^|&)resourcekey=([A-Za-z0-9_-]+)(?:&|$)/)?.[1];
  return key ? path + '?resourcekey=' + key : path;
}

export function checklistEmbedUrl(value) {
  const url = checklistResponderUrl(value);
  return url && url + (url.includes('?') ? '&' : '?') + 'embedded=true';
}
