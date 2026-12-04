const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_PROPERTIES = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'font-family', 'font-size', 'font-weight', 'text-anchor', 'opacity'] as const;

export async function diagramPng(svg: SVGSVGElement, content: SVGGElement): Promise<Uint8Array> {
  const bounds = content.getBBox();
  const padding = 30;
  const width = Math.ceil(bounds.width + padding * 2);
  const height = Math.ceil(bounds.height + padding * 2);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384 || width * height > 64_000_000) {
    throw new Error('The diagram is too large to export as a PNG. Move tables closer together or select fewer tables.');
  }
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const originals = [svg, ...svg.querySelectorAll('*')];
  const copies = [copy, ...copy.querySelectorAll('*')];
  originals.forEach((element, index) => {
    const clone = copies[index];
    if (!(clone instanceof SVGElement)) return;
    const computed = getComputedStyle(element);
    for (const property of STYLE_PROPERTIES) clone.style.setProperty(property, computed.getPropertyValue(property));
  });
  copy.setAttribute('xmlns', SVG_NS);
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  copy.setAttribute('viewBox', `${bounds.x - padding} ${bounds.y - padding} ${width} ${height}`);
  const copyContent = copy.querySelector('g[data-diagram-content]');
  if (!copyContent) throw new Error('The diagram could not be prepared for export.');
  copyContent.removeAttribute('transform');
  copy.querySelectorAll('.er-diagram-link-hit, .er-diagram-selection-overlay, .er-diagram-ui').forEach((element) => element.remove());
  copy.querySelectorAll('foreignObject').forEach((element) => {
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', String(Number(element.getAttribute('x')) + 12));
    text.setAttribute('y', String(Number(element.getAttribute('y')) + 18));
    text.setAttribute('fill', getComputedStyle(svg).getPropertyValue('--accent').trim());
    text.setAttribute('font-size', '11');
    text.textContent = element.textContent;
    element.replaceWith(text);
  });
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The diagram image could not be rendered.'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The diagram image could not be created.');
    context.fillStyle = getComputedStyle(svg).getPropertyValue('--bg-sunken').trim();
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      (result) => result ? resolve(result) : reject(new Error('The PNG image could not be encoded.')), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
