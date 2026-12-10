import { addFileNow, fileUrl, imageLink, imageLinkPattern } from '../services/fileStore';

/**
 * Images in a cell editor: the cell stores `![name](files/<id>)`; the editor shows it as a thumbnail (one
 * piece: the caret goes around it, Backspace removes it whole) and stores it back as the same link.
 */

const IMAGE_SELECTOR = 'img[data-file-id]';

/** A thumbnail of uploaded image `id` (the local copy while its upload is pending). */
function thumbnail(name: string, id: string): HTMLImageElement {
  const image = document.createElement('img');
  image.className = 'cell-editor-image';
  image.src = fileUrl({ id });
  image.alt = name;
  image.title = name;
  image.dataset.fileId = id;
  image.contentEditable = 'false';
  return image;
}

/** Shows the image links in an editor's text as thumbnails (text nodes only, so formatting stays). */
export function showEditorImages(editor: HTMLElement): void {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text);
  for (const node of textNodes) {
    const matches = [...node.data.matchAll(imageLinkPattern())];
    if (matches.length === 0) continue;
    const parts = document.createDocumentFragment();
    let end = 0;
    for (const match of matches) {
      parts.append(node.data.slice(end, match.index), thumbnail(match[1], match[2]));
      end = match.index + match[0].length;
    }
    parts.append(node.data.slice(end));
    node.replaceWith(parts);
  }
}

/** A copy of the editor's content with each thumbnail back as its image link (what the cell stores). */
export function withImageLinks(editor: HTMLElement): HTMLElement {
  const copy = editor.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLImageElement>(IMAGE_SELECTOR).forEach((image) => image.replaceWith(imageLink(image.alt, image.dataset.fileId ?? '')));
  return copy;
}

/** Pasted images, kept on the device (then uploaded), as thumbnails at the caret (undoable like typing). */
export function insertEditorImages(files: File[]): void {
  const html = files.map(addFileNow).map((ref) => thumbnail(ref.name, ref.id).outerHTML).join('');
  document.execCommand('insertHTML', false, html);
}
