/**
 * SVG -> PNG alt işlemi. stdin'den SVG okur, stdout'a PNG yazar.
 * Ana sunucudan ayrı çalışır: yerel (native) bir hata sunucuyu düşüremez.
 */
const path = require('path');

const FONT_FILE = path.resolve(__dirname, '../../public/fonts/SpaceGrotesk.ttf');

const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  try {
    const { Resvg } = require('@resvg/resvg-js');
    const svg = Buffer.concat(chunks).toString('utf8');
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: 1200 },
      font: { fontFiles: [FONT_FILE], loadSystemFonts: false, defaultFontFamily: 'Space Grotesk' }
    });
    process.stdout.write(resvg.render().asPng(), () => process.exit(0));
  } catch (error) {
    process.stderr.write(String(error && error.message ? error.message : error));
    process.exit(1);
  }
});
