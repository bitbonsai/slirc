export interface ResendEmailPayload {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

export class Resend {
  constructor(private readonly apiKey: string) {}
  emails = {
    send: async (payload: ResendEmailPayload, options?: { idempotencyKey?: string }) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" };
      if (options?.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
      const response = await fetch("https://api.resend.com/emails", { method: "POST", headers, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => null) as { id?: string; message?: string } | null;
      if (!response.ok) return { data: null, error: { message: body?.message || `Resend HTTP ${response.status}` } };
      return { data: body, error: null };
    },
  };
}
