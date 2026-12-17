/** Checks the width of pictures in cell text: npx tsx scripts/check-image-size.ts */
import assert from 'node:assert/strict';
import { imageLink, imageLinkPattern } from '../services/fileStore';
import { imageNameAndWidth, withImageWidth } from '../utils/imageSize';

assert.equal(imageLink('cat', 'f1', 240), '![cat|240](files/f1)');
assert.equal(imageLink('a|b [c]', 'f1'), '![a b  c ](files/f1)');
assert.ok(imageLinkPattern().test('![cat|240](files/f1)'));
assert.deepEqual(imageNameAndWidth('cat|240'), { name: 'cat', width: 240 });
assert.deepEqual(imageNameAndWidth('cat'), { name: 'cat' });
assert.equal(imageNameAndWidth('cat|1').width, 24);

// Only the picture meant changes; resizing again replaces the width; no width: the usual size.
const text = 'a ![cat](files/f1) b ![dog](files/f2) ![cat|99](files/f1)';
assert.equal(withImageWidth(text, 'f1', 1, 300), 'a ![cat](files/f1) b ![dog](files/f2) ![cat|300](files/f1)');
assert.equal(withImageWidth(text, 'f1', 0, 50), 'a ![cat|50](files/f1) b ![dog](files/f2) ![cat|99](files/f1)');
assert.equal(withImageWidth(text, 'f1', 1, undefined), 'a ![cat](files/f1) b ![dog](files/f2) ![cat](files/f1)');

console.log('image size checks passed');
