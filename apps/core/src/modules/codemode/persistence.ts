import { basename, dirname } from 'node:path';
import { copyJson } from '@earendil-works/chord/json';
import type { JsonObject, ToolExecutionApi } from '@earendil-works/pi-durable';
import {
  CodemodeEvidenceDoc,
  isRecord,
  IssuedDoc,
  redactManagedText,
  type Redactors,
  safeStore,
  sanitizeStoredCodemodeResultInPlace,
} from './helpers.js';

type Outputs = { readonly fullText: string | undefined; readonly paths: readonly string[] };

function isDocToken(token: unknown): token is { definition: { kind: string } } {
  return isRecord(token) && isRecord(token.definition) && typeof token.definition.kind === 'string';
}

function attachOutputs(result: JsonObject, task: string, outputs: Outputs, redactors: Redactors) {
  if (!isRecord(result.details) || !Array.isArray(result.output)) return;
  const { fullText, paths } = outputs;
  if (fullText !== undefined) {
    // Pi puts a header before its preview. Its full text excludes image labels.
    result.output = [
      result.output[0]!,
      { type: 'text', text: fullText },
      ...result.output.filter(block => isRecord(block) && block.type === 'image'),
    ];
  }
  if (!paths.length) return;
  const manifest: string[] = [];
  for (const path of paths) {
    // These paths come directly from the exclusive artifact writer.
    const clean = redactManagedText(path, [path], [dirname(dirname(path))], redactors.redactText);
    manifest.push(clean);
    if (fullText !== undefined) {
      result.output.push({ type: 'text', text: '[Image saved to ' + clean + ']' });
    } else {
      const virtual = 'wivyn-mem://codemode-' + task + '/' + basename(path);
      for (const block of result.output) {
        if (isRecord(block) && typeof block.text === 'string')
          block.text = block.text.replaceAll(virtual, clean);
      }
    }
  }
  result.details.artifactPaths = manifest;
}

// Pi's run and journal tokens are private. Observe the actual tokens supplied to tx.doc,
// then sanitize the new result on the transaction line, before Chord persists its draft.
export function persistenceBoundary(
  api: ToolExecutionApi,
  redactors: Redactors,
  outputs: Outputs,
): ToolExecutionApi['commit'] {
  return (change, context, options) =>
    api.commit(
      async tx => {
        let run: JsonObject | undefined;
        let store: JsonObject | undefined;
        let journal: JsonObject | undefined;
        const wrapped = new Proxy(tx, {
          get(target, prop) {
            if (prop !== 'doc') {
              const value = Reflect.get(target, prop);
              return typeof value === 'function' ? value.bind(target) : value;
            }
            return async (token: unknown, ...args: unknown[]) => {
              const doc: JsonObject = await Reflect.apply(target.doc, target, [token, ...args]);
              if (isDocToken(token)) {
                switch (token.definition.kind) {
                  case 'pi.codemode.run':
                    if (doc.result === undefined) run = doc;
                    break;
                  case 'pi.codemode.store':
                    store = doc;
                    if (isRecord(doc.values)) doc.values = safeStore(doc.values, redactors) as JsonObject;
                    break;
                  case 'pi.codemode.journal':
                    journal = doc;
                    break;
                }
              }
              return doc;
            };
          },
        });
        const out = await change(wrapped);
        if (store && isRecord(store.values)) store.values = safeStore(store.values, redactors) as JsonObject;
        if (journal && Array.isArray(journal.entries)) {
          // Acknowledged counts include globals, which have no NestedCallDoc member.
          const issued = await tx.doc(IssuedDoc, api.taskId);
          issued.count = Math.max(issued.count, Number(journal.firstIssued ?? 0));
          for (const entry of journal.entries) {
            if (isRecord(entry))
              issued.count = Math.max(issued.count, Number(entry.id), Number(entry.issuedAfter ?? 0));
          }
        }
        if (run && isRecord(run.result)) {
          // The transaction draft expires at commit. Return a detached copy on first execution.
          const result = copyJson(run.result as JsonObject) as JsonObject;
          const evidence = await tx.doc(CodemodeEvidenceDoc, api.taskId);
          sanitizeStoredCodemodeResultInPlace(result, redactors, evidence.argPreviews);
          attachOutputs(result, String(api.taskId), outputs, redactors);
          delete run.outputDir;
          run.result = result;
          if (isRecord(out) && Array.isArray(out.output)) Object.assign(out, result);
        }
        return out;
      },
      context,
      options,
    );
}
