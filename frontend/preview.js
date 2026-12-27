export function showPreview(url) {
  const img = document.getElementById('preview');
  if (img.getAttribute('src') === url) return;
  img.hidden = true;
  if (
    !/^https:\/\/(?:[\w-]+\.)*(?:sndcdn\.com|sndcdn\.net|ytimg\.com|rutube\.ru|rtbcdn\.ru)\//i.test(
      url,
    )
  ) {
    img.removeAttribute('src');
    return;
  }
  img.onload = () => {
    img.hidden = false;
  };
  img.src = url;
}
