import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';
import { getServerConfig } from '../env.ts';
import type { RawGeminiInvoiceExtraction } from './invoiceExtractionNormalize.ts';

const EXTRACTION_MODEL = 'gemini-4-hydrogen';

const EXTRACTION_SYSTEM_INSTRUCTION = `You are a maritime freight invoice data extraction engine for ClearPort.
Your job is to extract structured fields from a carrier or terminal demurrage/detention/per-diem PDF invoice.

CRITICAL ACCURACY RULES:
1. Extract ONLY values that are explicitly printed and legible in the document.
2. NEVER invent, guess, extrapolate, or synthesize missing dates, invoice numbers, container numbers, B/L numbers, carrier names, billed days, daily rates, currencies, or totals.
3. Return null for any field that is missing, illegible, or ambiguous.
4. Express all monetary amounts as exact integer minor units (cents, e.g., $150.00 -> 15000).
5. Express all dates strictly as YYYY-MM-DD (ISO 8601 date).
6. If the uploaded PDF is NOT an invoice or freight/terminal billing statement, or is blank/unreadable, set is_valid_invoice=false and explain why in rejection_reason.
7. Set extraction_confidence between 0.0 and 1.0 reflecting actual legibility and completeness.`;

const EXTRACTION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    is_valid_invoice: {
      type: Type.BOOLEAN,
      description: 'True only if the PDF is a legible billing invoice or freight/terminal charge statement.',
    },
    rejection_reason: {
      type: Type.STRING,
      nullable: true,
      description: 'If is_valid_invoice is false, short factual explanation.',
    },
    carrier_name: { type: Type.STRING, nullable: true },
    carrier_scac: { type: Type.STRING, nullable: true },
    invoice_number: { type: Type.STRING, nullable: true },
    invoice_date: { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD or null' },
    due_date: { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD or null' },
    currency: { type: Type.STRING, nullable: true, description: '3-letter ISO currency code e.g. USD' },
    bill_of_lading_number: { type: Type.STRING, nullable: true },
    shipment_reference: { type: Type.STRING, nullable: true },
    subtotal_cents: { type: Type.INTEGER, nullable: true },
    total_amount_cents: { type: Type.INTEGER, nullable: true },
    extraction_confidence: { type: Type.NUMBER, nullable: true },
    field_confidences: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        invoice_number: { type: Type.NUMBER, nullable: true },
        total_amount: { type: Type.NUMBER, nullable: true },
        dates: { type: Type.NUMBER, nullable: true },
        carrier: { type: Type.NUMBER, nullable: true },
        line_items: { type: Type.NUMBER, nullable: true },
      },
    },
    line_items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          container_number: { type: Type.STRING, nullable: true },
          charge_type: {
            type: Type.STRING,
            description: 'e.g. demurrage, detention, per_diem, storage, chassis, terminal_handling, other',
          },
          description: { type: Type.STRING, nullable: true },
          period_start: { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD or null' },
          period_end: { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD or null' },
          billed_days: { type: Type.NUMBER, nullable: true },
          daily_rate_cents: { type: Type.INTEGER, nullable: true },
          line_total_cents: { type: Type.INTEGER, nullable: true },
        },
        required: ['charge_type'],
      },
    },
  },
  required: ['is_valid_invoice', 'line_items'],
};

let cachedAi: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const cfg = getServerConfig();
  if (!cfg.geminiApiKey) {
    throw new GeminiExtractionError(
      'GEMINI_NOT_CONFIGURED',
      'GEMINI_API_KEY is not configured on the server.',
      503
    );
  }
  if (!cachedAi || cachedApiKey !== cfg.geminiApiKey) {
    cachedAi = new GoogleGenAI({
      apiKey: cfg.geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = cfg.geminiApiKey;
  }
  return cachedAi;
}

export class GeminiExtractionError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isRetryableStatus(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function mapGeminiError(err: unknown): GeminiExtractionError {
  if (err instanceof GeminiExtractionError) return err;
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : 'Gemini extraction failed.';

  if (status === 400 || msg.includes('API_KEY_INVALID')) {
    return new GeminiExtractionError(
      'GEMINI_BAD_REQUEST',
      'Unable to parse PDF with Gemini or invalid API key configuration.',
      422
    );
  }
  if (status === 403 || msg.includes('PERMISSION_DENIED')) {
    return new GeminiExtractionError(
      'GEMINI_PERMISSION_DENIED',
      'Gemini API access was denied. Check GEMINI_API_KEY in Settings -> Secrets.',
      502
    );
  }
  if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
    return new GeminiExtractionError(
      'GEMINI_RATE_LIMITED',
      'Gemini extraction quota temporarily exceeded. Please retry shortly.',
      429
    );
  }
  return new GeminiExtractionError(
    'GEMINI_UPSTREAM_ERROR',
    'Invoice extraction service encountered an upstream error. Please retry.',
    502
  );
}

export async function extractInvoiceFromPdfBuffer(
  pdfBuffer: Buffer
): Promise<RawGeminiInvoiceExtraction> {
  const ai = getGeminiClient();

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response: GenerateContentResponse = await ai.models.generateContent({
        model: EXTRACTION_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'application/pdf',
                data: pdfBuffer.toString('base64'),
              },
            },
            {
              text: 'Extract all invoice header fields, line items, container numbers, B/L references, charge types, charge dates, billed days, daily rates, and confidence scores from this maritime PDF invoice. Return null for any unprinted field.',
            },
          ],
        },
        config: {
          systemInstruction: EXTRACTION_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: EXTRACTION_RESPONSE_SCHEMA,
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new GeminiExtractionError(
          'GEMINI_EMPTY_RESPONSE',
          'Gemini returned an empty extraction response.',
          502
        );
      }

      try {
        return JSON.parse(rawText) as RawGeminiInvoiceExtraction;
      } catch {
        throw new GeminiExtractionError(
          'GEMINI_INVALID_JSON',
          'Gemini returned malformed JSON during invoice extraction.',
          502
        );
      }
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isRetryableStatus(err)) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
      throw mapGeminiError(err);
    }
  }

  throw mapGeminiError(lastErr);
}
