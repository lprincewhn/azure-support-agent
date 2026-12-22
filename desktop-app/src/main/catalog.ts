import * as fs from 'fs';
import * as path from 'path';
import type { ClassificationOption, Result, ServiceOption } from '../shared/types';
import type { AzureCli } from './azure';

const SERVICE_ID = /^\/providers\/Microsoft\.Support\/services\/([0-9a-f-]{36})$/i;

export function serviceGuid(serviceId: string): string | undefined {
  return SERVICE_ID.exec(serviceId)?.[1];
}

export function classificationBelongsTo(classificationId: string, serviceId: string): boolean {
  return classificationId.toLowerCase().startsWith(`${serviceId.toLowerCase()}/problemclassifications/`);
}

/**
 * Support service catalog. Reads the snapshot bundled with the skill when available and falls back to
 * the Azure CLI support extension.
 */
export class Catalog {
  private services?: ServiceOption[];
  private readonly classifications = new Map<string, ClassificationOption[]>();

  constructor(
    private readonly directory: string | undefined,
    private readonly azure: AzureCli,
  ) {}

  private readJson(file: string): unknown {
    if (!this.directory) return undefined;
    const full = path.join(this.directory, file);
    try {
      return JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      return undefined;
    }
  }

  async listServices(): Promise<Result<ServiceOption[]>> {
    if (this.services) return { ok: true, value: this.services };
    const raw = this.readJson('services.json');
    if (Array.isArray(raw)) {
      this.services = raw
        .filter((item: any) => typeof item?.id === 'string' && SERVICE_ID.test(item.id))
        .map((item: any) => ({
          id: String(item.id),
          displayName: String(item.displayName ?? item.name),
          resourceTypes: Array.isArray(item.resourceTypes) ? item.resourceTypes.map(String) : [],
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      return { ok: true, value: this.services };
    }
    const result = await this.azure.listServices();
    if (result.ok) this.services = result.value.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return result;
  }

  async listClassifications(serviceId: string): Promise<Result<ClassificationOption[]>> {
    const guid = serviceGuid(serviceId);
    if (!guid) return { ok: false, error: { kind: 'invalid-input', message: '服务 ID 格式无效。' } };
    const cached = this.classifications.get(guid);
    if (cached) return { ok: true, value: cached };
    const raw = this.readJson(path.join('problem-classifications', `${guid}.json`));
    let value: ClassificationOption[];
    if (Array.isArray(raw)) {
      value = raw
        .filter((item: any) => typeof item?.id === 'string')
        .map((item: any) => ({ id: String(item.id), displayName: String(item.displayName ?? item.name) }));
    } else {
      const result = await this.azure.listClassifications(guid);
      if (!result.ok) return result;
      value = result.value;
    }
    value = value.filter((item) => classificationBelongsTo(item.id, serviceId));
    this.classifications.set(guid, value);
    return { ok: true, value };
  }

  async findService(serviceId: string): Promise<ServiceOption | undefined> {
    const services = await this.listServices();
    return services.ok ? services.value.find((s) => s.id.toLowerCase() === serviceId.toLowerCase()) : undefined;
  }

  /** Picks the service whose resource types include the given ARM type. */
  async serviceForResourceType(resourceType: string): Promise<ServiceOption | undefined> {
    const services = await this.listServices();
    if (!services.ok || !resourceType) return undefined;
    const type = resourceType.toLowerCase();
    return services.value.find((s) => s.resourceTypes.some((t) => t.toLowerCase() === type));
  }

  /** Best-effort keyword match; the user always confirms the result in the editor. */
  async matchByKeywords<T extends { displayName: string }>(options: T[], keywords: string[]): Promise<T | undefined> {
    const words = keywords.map((k) => k.toLowerCase().trim()).filter((k) => k.length >= 2);
    if (words.length === 0) return undefined;
    let best: { option: T; score: number } | undefined;
    for (const option of options) {
      const name = option.displayName.toLowerCase();
      const score = words.reduce((sum, word) => sum + (name.includes(word) ? word.length : 0), 0);
      if (score > 0 && (!best || score > best.score)) best = { option, score };
    }
    return best?.option;
  }
}

export function defaultCatalogDirectory(appRoot: string, resourcesPath: string | undefined): string | undefined {
  const candidates = [
    path.join(appRoot, '..', 'skills', 'azure-support-ticket', 'catalog'),
    resourcesPath ? path.join(resourcesPath, 'catalog') : undefined,
  ].filter((p): p is string => Boolean(p));
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'services.json')));
}
