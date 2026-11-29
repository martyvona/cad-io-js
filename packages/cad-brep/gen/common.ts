// gen/header.ts's building blocks: names, comment wrapping, and the C text for a column layout (the columns, the reader
// that checks a buffer's header), so the model's and the analysis's headers read alike.

import type { ColumnOf } from '../src/columns.ts';

export const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

/** Text word-wrapped to lines of at most 120 characters, each starting with `lead`. */
export function wrap(text: string, lead: string): string[] {
  const lines: string[] = [];
  let line = lead;
  for (const w of text.split(/\s+/)) {
    if (line.length + 1 + w.length > 120 && line.trim() !== lead.trim()) {
      lines.push(line);
      line = lead;
    }
    line += (line === lead ? '' : ' ') + w;
  }
  lines.push(line);
  return lines;
}

/** A layout's text for a generator: its magic, its columns in buffer order and its header's size. */
export interface Format {
  magic: string;
  columns: readonly ColumnOf<string>[];
  headerBytes: number;
}

const C_TYPES = { u8: 'uint8_t', i32: 'int32_t', u32: 'uint32_t', f64: 'double' } as const;

export function cEnum(name: string, prefix: string, table: Record<string, number>): string[] {
  return [`enum ${name} {`, ...Object.entries(table).map(([k, v]) => `  ${prefix}_${snake(k).toUpperCase()} = ${v},`),
    '};', ''];
}

export const named = (names: readonly string[]) => Object.fromEntries(names.map((n, k) => [n, k]));

/**
 * A C header: `intro` (its leading comment), the guard, the magic and header size, the column enum, `body` (enums,
 * notes), the view type, `<p>_open` and the typed accessors, every name prefixed by `p` (CBR_, cbr_ for `cbr`).
 */
export function cHeader(p: string, guard: string, f: Format, intro: string[], body: string[]): string {
  const P = p.toUpperCase();
  const out = [
    ...intro,
    `#ifndef ${guard}`,
    `#define ${guard}`,
    '',
    '#include <stddef.h>',
    '#include <stdint.h>',
    '#include <string.h>',
    '',
    `#define ${P}_MAGIC "${f.magic}"`,
    `#define ${P}_HEADER_BYTES ${f.headerBytes}`,
    '',
    '/* The columns in buffer order: table, column, element type and values per row. */',
    `enum ${p}_column {`,
    ...f.columns.map((c) => `  ${P}_${snake(c.table).toUpperCase()}_${snake(c.column).toUpperCase()}, `
      + `/* ${C_TYPES[c.type]} x ${c.width} */`),
    `  ${P}_COLUMN_COUNT`,
    '};',
    '',
    ...body,
    '/* One column: its values and their count (rows times its width). */',
    'typedef struct {',
    '  const void* data;',
    '  uint32_t count;',
    `} ${p}_view;`,
    '',
    `/* The columns of a buffer of \`size\` bytes into \`views\` (${P}_COLUMN_COUNT of them): 0, or -1 if it `
      + 'isn\'t one. */',
    `static inline int ${p}_open(const uint8_t* buf, size_t size, ${p}_view* views) {`,
    `  static const uint8_t bytes[${P}_COLUMN_COUNT] = {`,
    ...wrap(f.columns.map((c) => `${({ u8: 1, i32: 4, u32: 4, f64: 8 })[c.type]},`).join(' '), '    '),
    '  };',
    '  uint32_t n, k;',
    `  if (((uintptr_t)buf & 7) != 0 || size < ${P}_HEADER_BYTES || memcmp(buf, ${P}_MAGIC, 4) != 0) return -1;`,
    '  memcpy(&n, buf + 4, 4);',
    `  if (n != ${P}_COLUMN_COUNT) return -1;`,
    '  for (k = 0; k < n; k++) {',
    '    uint32_t offset, count;',
    '    memcpy(&offset, buf + 8 + 8 * k, 4);',
    '    memcpy(&count, buf + 12 + 8 * k, 4);',
    `    if ((offset & 7) != 0 || offset < ${P}_HEADER_BYTES || offset > size`,
    '      || (uint64_t)count * bytes[k] > size - offset) return -1;',
    '    views[k].data = buf + offset;',
    '    views[k].count = count;',
    '  }',
    '  return 0;',
    '}',
    '',
    `#define ${P}_U8(v) ((const uint8_t*)(v).data)`,
    `#define ${P}_I32(v) ((const int32_t*)(v).data)`,
    `#define ${P}_U32(v) ((const uint32_t*)(v).data)`,
    `#define ${P}_F64(v) ((const double*)(v).data)`,
    '',
    '#endif',
    '',
  ];
  return out.join('\n');
}
