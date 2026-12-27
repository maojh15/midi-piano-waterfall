// Bundle all local assets so the file can be copied and opened directly.
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const page = read('index.html')
  .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + read('style.css') + '</style>')
  .replace(/<script src="([a-z0-9]+\.js)"><\/script>/g, (_, file) =>
    '<script>\n' + read(file) + '</script>');
fs.mkdirSync(path.join(__dirname, 'output'), {recursive:true});
fs.writeFileSync(path.join(__dirname, 'output', 'PianoStream.html'), page);
