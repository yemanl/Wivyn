export const FILES: Record<string, string> = {
  'README.md': '# fruit-ledger\n\nAdds up what the fruit in `data/items.csv` costs.\n\n    node src/check.js\n',
  'data/items.csv': 'name,count,price\napple,4,0.5\n\nbanana,6,0.25\ncherry,20,0.1\n',
  'src/inventory.js': [
    "import { readFileSync } from 'node:fs';",
    '',
    'export function items(path) {',
    "  const [, ...rows] = readFileSync(path, 'utf8').split('\\n');",
    '  return rows.map(row => {',
    "    const [name, count, price] = row.split(',');",
    '    return { name, count: Number(count), price: Number(price) };',
    '  });',
    '}',
    '',
    'export function total(list) {',
    '  return list.reduce((sum, item) => sum + item.count * item.price, 0);',
    '}',
    '',
  ].join('\n'),
  'src/check.js': [
    "import { items, total } from './inventory.js';",
    '',
    "const list = items(new URL('../data/items.csv', import.meta.url).pathname);",
    "console.log('total', total(list));",
    '',
  ].join('\n'),
};

export const TURNS = [
  '读一下 README.md，用一句话告诉我这个项目是做什么的。',
  '列出项目里所有的文件。',
  '跑一下 `node src/check.js`，告诉我输出了什么。',
  '输出对吗？看看 src/inventory.js，找出问题在哪。',
  '修好它，空行不该算进去。',
  '再跑一次 check，确认结果对了。',
  '在 data/items.csv 里加一行：pear，3 个，每个 1.5。',
  '再跑一次 check。',
  '给 total 函数上面加一行注释，说明金额是怎么算的。',
  '把 check.js 的输出改成每种水果一行「名称: 金额」，最后一行是合计。',
  '跑一下看看新的输出。',
  '总结一下这次我们改了哪些文件，各改了什么。',
];

