/** The JSON the API speaks. Shared with the web app, so the two can't drift apart. */
export interface SampleJson {
  id: string;
  name: string;
  size: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  createdAt: string;
  /** Where to play it. Supports range requests. */
  audio: string;
  // Everything below is null until the file has been analysed.
  seconds: number | null;
  sampleRate: number | null;
  channels: number | null;
  bits: number | null;
  peakDb: number | null;
  rmsDb: number | null;
  bpm: number | null;
  /** 400 pairs of signed bytes (lowest and highest point per column), in base64. */
  peaks: string | null;
}

export interface ListJson {
  samples: SampleJson[];
  /** Pass as ?cursor= to get the next page. Null on the last one. */
  next: string | null;
}

export interface UploadJson {
  sample: SampleJson;
  /** True when this exact file was already in the library. */
  duplicate: boolean;
}

export interface ErrorJson {
  error: { code: string; message: string };
}
