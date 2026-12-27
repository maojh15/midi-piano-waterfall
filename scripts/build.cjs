// Bundle all local assets so the file can be copied and opened directly.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const page = read('index.html')
  .replace('<link rel="stylesheet" href="src/style.css">', () => '<style>\n' + read('src/style.css') + '</style>')
  .replace(/<script src="src\/([a-z0-9]+\.js)"><\/script>/g, (_, file) =>
    '<script>\n' + read(path.join('src', file)) + '</script>');
fs.mkdirSync(path.join(root, 'output'), {recursive:true});
fs.writeFileSync(path.join(root, 'output', 'PianoStream.html'), page);
