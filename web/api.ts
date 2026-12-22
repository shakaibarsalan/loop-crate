import type { ErrorJson, ListJson, SampleJson, UploadJson } from "../src/api-types.ts";

export type { SampleJson };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Filter {
  q: string;
  bpmMin: string;
  bpmMax: string;
}

export async function listSamples(filter: Filter, cursor: string | null, signal?: AbortSignal): Promise<ListJson> {
  const query = new URLSearchParams();
  if (filter.q.trim()) query.set("q", filter.q.trim());
  if (filter.bpmMin) query.set("bpm_min", filter.bpmMin);
  if (filter.bpmMax) query.set("bpm_max", filter.bpmMax);
  if (cursor) query.set("cursor", cursor);
  return read(await fetch(`/api/samples?${query}`, { signal: signal ?? null }));
}

export async function deleteSample(id: string, key: string): Promise<void> {
  const response = await fetch(`/api/samples/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${key}` } });
  if (!response.ok && response.status !== 404) await read(response);
}

/** Asks until the analysis is done, less and less often. */
export async function whenAnalysed(id: string): Promise<SampleJson> {
  for (let wait = 400; ; wait = Math.min(wait * 1.3, 5000)) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    const { sample } = await read<{ sample: SampleJson }>(await fetch(`/api/samples/${id}`));
    if (sample.status !== "processing") return sample;
  }
}

/** fetch can't report upload progress, so this one still needs XMLHttpRequest. */
export function uploadSample(file: File, key: string, onProgress: (share: number) => void): Promise<UploadJson> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/samples?name=${encodeURIComponent(file.name)}`);
    request.setRequestHeader("Authorization", `Bearer ${key}`);
    request.responseType = "json";
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onerror = () => reject(new ApiError(0, "The connection was lost."));
    request.onload = () => {
      if (request.status < 300) resolve(request.response as UploadJson);
      else reject(new ApiError(request.status, (request.response as ErrorJson | null)?.error?.message ?? "The upload failed."));
    };
    request.send(file);
  });
}

async function read<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as T | ErrorJson | null;
  if (response.ok && body) return body as T;
  throw new ApiError(response.status, (body as ErrorJson | null)?.error?.message ?? "The server didn't answer properly.");
}
