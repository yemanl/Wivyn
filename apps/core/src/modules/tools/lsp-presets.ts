import { constants as fsConstants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type ServerSpec = {
  readonly id: string;
  readonly displayName: string;
  readonly extensions: readonly string[];
  readonly binaries: readonly string[];
  readonly args: readonly string[];
  readonly rootMarkers: readonly string[];
  readonly installHint?: string | undefined;
  readonly installCommand?: string | undefined;
  readonly icon?: string | undefined;
  readonly languageId: (ext: string) => string;
};

export type CustomServerConfig = {
  disabled?: boolean;
  displayName?: string;
  extensions?: string[];
  command?: string;
  args?: string[];
  rootMarkers?: string[];
  languageId?: string;
  installHint?: string;
  installCommand?: string;
};

/** Strips trailing parenthetical alternatives such as `(or brew install ...)` so copied commands run cleanly. */
export function extractInstallCommand(hint?: string | null): string | null {
  const trimmed = hint?.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s*(?:\(or\b[^)]*\)|（或[^）]*）)\s*$/i, '').trim();
  return cleaned || trimmed;
}

export type LspConfigFile = {
  servers?: Record<string, CustomServerConfig>;
};

export const HOME = homedir();

export const DEFAULT_SERVER_SPECS: readonly ServerSpec[] = [
  {
    id: 'typescript',
    displayName: 'TypeScript/JavaScript',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    binaries: [
      'typescript-language-server',
      '/opt/homebrew/bin/typescript-language-server',
      '/usr/local/bin/typescript-language-server',
    ],
    args: ['--stdio'],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    installCommand: 'npm install -g typescript-language-server typescript',
    installHint: 'npm install -g typescript-language-server typescript',
    languageId(ext) {
      if (ext === '.tsx') return 'typescriptreact';
      if (ext === '.jsx') return 'javascriptreact';
      if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'javascript';
      return 'typescript';
    },
  },
  {
    id: 'swift',
    displayName: 'Swift',
    extensions: ['.swift'],
    binaries: ['sourcekit-lsp', '/usr/bin/sourcekit-lsp'],
    args: [],
    rootMarkers: ['Package.swift', 'buildServer.json'],
    installCommand: 'xcode-select --install',
    installHint: 'xcode-select --install',
    languageId: () => 'swift',
  },
  {
    id: 'rust',
    displayName: 'Rust',
    extensions: ['.rs'],
    binaries: [
      'rust-analyzer',
      '/opt/homebrew/bin/rust-analyzer',
      '/usr/local/bin/rust-analyzer',
      join(HOME, '.cargo/bin/rust-analyzer'),
    ],
    args: [],
    rootMarkers: ['Cargo.toml'],
    installCommand: 'rustup component add rust-analyzer',
    installHint: 'rustup component add rust-analyzer (or brew install rust-analyzer)',
    languageId: () => 'rust',
  },
  {
    id: 'go',
    displayName: 'Go',
    extensions: ['.go'],
    binaries: ['gopls', '/opt/homebrew/bin/gopls', '/usr/local/bin/gopls', join(HOME, 'go/bin/gopls')],
    args: [],
    rootMarkers: ['go.mod', 'go.work'],
    installCommand: 'go install golang.org/x/tools/gopls@latest',
    installHint: 'go install golang.org/x/tools/gopls@latest (or brew install gopls)',
    languageId: () => 'go',
  },
  {
    id: 'python',
    displayName: 'Python',
    extensions: ['.py', '.pyi'],
    binaries: [
      'basedpyright-langserver',
      'pyright-langserver',
      '/opt/homebrew/bin/basedpyright-langserver',
      '/opt/homebrew/bin/pyright-langserver',
      '/usr/local/bin/pyright-langserver',
    ],
    args: ['--stdio'],
    rootMarkers: ['pyproject.toml', 'pyrightconfig.json', 'setup.py', 'requirements.txt'],
    installCommand: 'brew install pyright',
    installHint: 'brew install pyright (or pipx install basedpyright)',
    languageId: () => 'python',
  },
  {
    id: 'clangd',
    displayName: 'C/C++',
    extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.m', '.mm'],
    binaries: [
      'clangd',
      '/usr/bin/clangd',
      '/opt/homebrew/opt/llvm/bin/clangd',
      '/usr/local/opt/llvm/bin/clangd',
    ],
    args: [],
    rootMarkers: ['compile_commands.json', 'CMakeLists.txt', 'Makefile', '.clangd'],
    installCommand: 'xcode-select --install',
    installHint: 'xcode-select --install (or brew install llvm)',
    languageId(ext) {
      if (ext === '.c') return 'c';
      if (ext === '.m') return 'objective-c';
      if (ext === '.mm') return 'objective-cpp';
      return 'cpp';
    },
  },
];

export async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function resolveBinary(candidates: readonly string[]): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes('/')) {
      if (await isExecutable(candidate)) return candidate;
      continue;
    }
    for (const dir of pathDirs) {
      const full = join(dir, candidate);
      if (await isExecutable(full)) return full;
    }
  }
  return null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk upward from `dirname(filePath)` to `boundary` (inclusive) looking for one of `markers`.
 * Returns `{ root, hasMarker }` so automatic post-edit diagnostics only fire inside real projects.
 */
export async function findProjectRoot(
  filePath: string,
  boundary: string,
  markers: readonly string[],
): Promise<{ root: string; hasMarker: boolean }> {
  const absBoundary = resolve(boundary);
  let current = resolve(dirname(filePath));
  while (true) {
    for (const marker of markers) {
      if (await exists(join(current, marker))) {
        return { root: current, hasMarker: true };
      }
    }
    if (current === absBoundary) break;
    const parent = dirname(current);
    if (parent === current) break;
    if (!parent.startsWith(absBoundary) && absBoundary !== '/') break;
    current = parent;
  }
  return { root: absBoundary, hasMarker: false };
}
