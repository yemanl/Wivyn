// Pele: Mermaid guidance and a syntax check. Seeded into ~/.wivyn/extensions/pele once; the owner may edit or delete it.
import { defineTool, defineVine, section, Type } from '@wivyn/vine';
import { detectType, parse, PeleError } from 'pele';

const LIMITS = { limit: 50_000, maxEdges: 5_000 };

const guidance = `Replies can include \`\`\`mermaid code blocks; Pergola renders them inline as themed SVG diagrams with Pele.
Use a diagram when structure, flow, state transitions, sequences or entity relationships are clearer visually than in prose.
Prefer standard Mermaid types (flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, gantt, mindmap, timeline, kanban, architecture-beta).
Keep labels concise, avoid raw HTML tags or external images, and call diagram_check before sending complex diagrams so syntax errors are fixed first.`;

export default defineVine({
  name: 'pele',
  description: 'Mermaid 图表绘图指导与 diagram_check 语法预检',
  sections: [section('pele', () => guidance)],
  tools: [
    { ...defineTool({
      name: 'diagram_check',
      description: 'Validate Mermaid diagram syntax with Pele before including it in a reply or file.',
      parameters: Type.Object({ source: Type.String() }),
      replay: 'safe',
      async execute({ source }) {
        try {
          const parsed = parse(source, LIMITS);
          return {
            output: [{
              type: 'text',
              text: JSON.stringify({ ok: true, type: detectType(source) ?? parsed.type, mermaidType: parsed.mermaidType }),
            }],
          };
        } catch (error) {
          if (error instanceof PeleError) {
            return {
              isError: true,
              output: [{
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  code: error.code,
                  type: error.type,
                  mermaidType: error.mermaidType,
                  line: error.line,
                  column: error.column,
                  snippet: error.snippet,
                  message: error.message,
                }),
              }],
            };
          }
          throw error;
        }
      },
    }), effect: 'none' },
  ],
});
