import assert from 'node:assert/strict';

export async function widths(page, label) {
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const open of [false, true]) {
      const actual = await page.evaluate(expand => {
        for (const disclosure of document.querySelectorAll('details')) disclosure.open = expand;
        for (const table of document.querySelectorAll('table')) {
          if (table.offsetWidth > table.parentElement.clientWidth && getComputedStyle(table.parentElement).overflowX !== 'auto') {
            throw new Error('Uncontained table overflow');
          }
        }
        return document.documentElement.scrollWidth;
      }, open);
      assert(actual <= width, `${label} is ${actual}px wide at ${width}px, open=${open}`);
    }
  }
  console.log(label, 'fits 320/390/768/1280 closed and open');
}
