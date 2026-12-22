import * as fs from 'fs';
import * as path from 'path';
import type { Settings } from '../shared/types';
import { coerceSettings } from './validation';

export const DEFAULT_SETTINGS: Settings = {
  language: 'zh-hans',
  modelProvider: 'claude-code',
  retention: 'memory',
  rememberContact: false,
};

/** Non-sensitive preferences stored as JSON in the user data directory. Never stores tokens. */
export class SettingsStore {
  private current: Settings;

  constructor(private readonly file: string) {
    this.current = this.load();
  }

  private load(): Settings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return coerceSettings(raw, DEFAULT_SETTINGS) ?? { ...DEFAULT_SETTINGS };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  get(): Settings {
    return { ...this.current, contact: this.current.contact ? { ...this.current.contact } : undefined };
  }

  update(next: Settings): Settings {
    const sanitized: Settings = { ...next, contact: next.rememberContact ? next.contact : undefined };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 });
    this.current = sanitized;
    return this.get();
  }
}
