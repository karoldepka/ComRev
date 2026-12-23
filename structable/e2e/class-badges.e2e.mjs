// A class's badge on its nodes (tree-table/ClassBadgeIcon.tsx, utils/glyphPlace.ts): its initial, or its icon, stands
// in the middle of the badge, the same room above it as below and left as right, on a sharp screen and on one scaled
// to 125 %. Unit tests: utils/glyphPlace.test.ts.
import { e2e, runStamp, TABLE } from './harness.mjs';
import { roomAroundText, roomText } from './ink.mjs';

const stamp = runStamp();
/** Letters seen left (L), right (J: with a tail) and in the middle (M) of the room they take, and an emoji. */
const classes = [
  { letter: 'M', color: '#2020c0' },
  { letter: 'L', color: '#157f3b' },
  { letter: 'O', color: '#b91c1c' },
  { letter: 'I', color: '#7c3aed', icon: '🧘' },
].map((each) => ({ ...each, id: `__Test_Claude_cb${each.letter.toLowerCase()}${stamp}`, name: `${each.letter} __Test_Claude_badge_${stamp}` }));
const rows = classes.map((each) => ({ id: `${each.id}n`, name: `__Test_Claude_cb_${each.letter}_${stamp}`, classId: each.id }));

await e2e('class badges', async ({ check, client, cleanup, openPage }) => {
  cleanup(() => client('for (const id of a) await c.deleteRow("classes", id);', classes.map((each) => each.id)));
  cleanup(() => client('for (const id of a.ids) await c.deleteRow(a.t, id);', { t: TABLE, ids: rows.map((row) => row.id) }));
  await client(`
    for (const each of a.classes) {
      await c.createRowClass('classes', each.id, each.name, each.color);
      if (each.icon) await c.upsertCellValue(each.id, 'icon', each.icon, 'classes');
    }
    for (const row of a.rows) {
      await c.createRow(a.t, row.id, { full_name: row.name });
      await c.setRowClasses(a.t, row.id, [row.classId, a.t]);
    }
    while (c.queueLength > 0) await new Promise((resolve) => setTimeout(resolve, 100));
  `, { t: TABLE, classes, rows });

  for (const deviceScaleFactor of [3, 1.25]) {
    const page = await openPage({ deviceScaleFactor });
    // Letters are drawn on whole pixels of the screen: half of one off the middle is one more on one side. An icon has
    // no disc, and may be another half off its place as laid out.
    const pixel = 1 / deviceScaleFactor + 0.06;
    for (const [index, each] of classes.entries()) {
      const badge = page.locator(`td[data-row="${rows[index].id}"] .row-object-button .class-badge`).first();
      await badge.waitFor();
      const room = await roomAroundText(badge);
      const what = `${each.icon ?? each.letter} at ${deviceScaleFactor * 100} %`;
      const allowed = each.icon ? 2 * pixel : pixel;
      check(`${what}: as much room above as below`, Math.abs(room.above - room.below) <= allowed, roomText(room));
      check(`${what}: …and left as right`, Math.abs(room.left - room.right) <= Math.max(allowed, 0.5), roomText(room));
    }
    await page.context().close();
  }
});
