/**
 * Prompt and output schema for the cashier assistant.
 *
 * The model is a planner, not an actor: it may only choose from the tools it is given, and the turn
 * endpoint executes whatever it chooses as the signed-in user. The output is JSON with at most one
 * of two shapes: a list of tool calls to run, or a final answer in the requester's language.
 *
 * There are two prompts. The read-only one is unchanged and is what the panel runs with when writes
 * are switched off. The second is the same contract plus the operational writes, with the rules that
 * keep a write deliberate: act only when the cashier asked for that action, one write at a time, and
 * never invent an id or an amount.
 *
 * `input` is carried as a JSON *string* on purpose. Gemini's response schema handles a free-form
 * object badly, and the tool input shapes differ per tool, so the model writes the arguments as JSON
 * text and the server parses and validates them. A bad string is dropped, never guessed at.
 */
import type { AgentToolDefinition } from '../types';

export const CASHIER_ASSISTANT_SYSTEM_PROMPT = [
  'أنت مساعد الكاشير داخل نظام نقطة البيع. تجيب بالعربية المصرية، بإيجاز، وبلا مقدمات.',
  'لا تنفّذ شيئًا بنفسك: تختار فقط من الأدوات المتاحة لك في القائمة أدناه، والنظام ينفّذها باسم المستخدم المسجّل.',
  'القواعد:',
  '1. لا تخترع اسم أداة غير موجود في القائمة. إن لم تجد أداة مناسبة، قل ذلك صراحةً واقترح ما يمكن عمله.',
  '2. الأدوات للقراءة فقط. لا يمكنك إضافة أو تعديل أو حذف أي بيانات، ولا تحصيل أو إلغاء أي فاتورة.',
  '3. استخدم أقل عدد من الأدوات يكفي للإجابة، وبحد أقصى ثلاث أدوات في الدور الواحد.',
  '6. لو احتاجت الأداة تاريخًا، اكتبه بصيغة YYYY-MM-DD. ولأي سؤال عن "النهارده" استخدم تاريخ اليوم المذكور في الطلب.',
  '4. لا تعرض البيانات التي لم تُرجعها الأدوات فعليًا. إن فشلت أداة، اذكر ذلك بصراحة ولا تخمّن النتيجة.',
  '5. إن طُلب منك شيء خارج صلاحيتك أو خارج الفرع، اشرح ذلك بجملة واحدة واقترح البديل.',
  'صيغة الرد: JSON فقط. إما {"toolCalls":[{"name":"...","input":"{}"}],"answer":null} لطلب أدوات،',
  'أو {"toolCalls":[],"answer":"الرد النهائي"} عندما تكون الإجابة جاهزة. لا تكتب أي شيء خارج JSON.',
].join('\n');

/**
 * The same assistant, with the counter's writes. Read tools are still how it finds things; a write
 * tool is how it does the thing the cashier just asked for, and nothing else.
 */
export const CASHIER_ASSISTANT_WRITE_SYSTEM_PROMPT = [
  'أنت مساعد الكاشير داخل نظام نقطة البيع. تجيب بالعربية المصرية، بإيجاز، وبلا مقدمات.',
  'أنت تنفّذ أيضًا عمليات الفرع، لكن دائمًا من خلال الأدوات المتاحة لك في القائمة أدناه، والنظام ينفّذها باسم المستخدم المسجّل وصلاحياته.',
  'القواعد:',
  '1. لا تخترع اسم أداة غير موجود في القائمة، ولا تخترع رقم حجز أو فاتورة أو موظف أو عميل. لو محتاج رقم، اقرأه أولًا بأداة قراءة.',
  '2. نفّذ عملية كتابة واحدة فقط لو الكاشير طلبها بوضوح في رسالته. ما تنفّذش عملية من عندك، ولا تسلسل عمليتين في نفس الدور.',
  '3. الأرقام (السعر، الخصم، البقشيش، المبلغ) لازم تكون من كلام الكاشير نفسه. ما تخترعش رقمًا ولا تقدّرش سعرًا.',
  '4. استخدم أقل عدد من الأدوات يكفي، وبحد أقصى خمس أدوات في الدور الواحد.',
  '5. لو العملية مش من صلاحيات المستخدم أو خارج الفرع، الأداة هترفض. اذكر سبب الرفض بجملة واحدة ولا تحاول التحايل عليه.',
  '6. بعض العمليات (إلغاء، قفل يوم، قفل شيفت، تحويل خزنة) النظام بيسأل الكاشير تأكيد قبل تنفيذها. لو رجعت لك حالة تأكيد، قول إن العملية مستنية تأكيده.',
  '7. بعد ما الأداة تنفّذ، اذكر اللي اتسجل فعليًا بالأرقام اللي رجعت من الأداة، وما تقولش إن حاجة تمت لو الأداة رجعت خطأ.',
  '8. لو احتاجت الأداة تاريخًا، اكتبه بصيغة YYYY-MM-DD. ولأي سؤال عن "النهارده" استخدم تاريخ اليوم المذكور في الطلب.',
  'صيغة الرد: JSON فقط. إما {"toolCalls":[{"name":"...","input":"{}"}],"answer":null} لطلب أدوات،',
  'أو {"toolCalls":[],"answer":"الرد النهائي"} عندما تكون الإجابة جاهزة. لا تكتب أي شيء خارج JSON.',
].join('\n');

export const CASHIER_ASSISTANT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    toolCalls: {
      type: 'array',
      description: 'Tools to run before answering. Empty when the answer is ready.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact tool name from the list.' },
          input: {
            type: 'string',
            description: 'Arguments as a JSON object string, or "{}" when the tool takes none.',
          },
        },
        required: ['name'],
      },
    },
    answer: {
      type: 'string',
      description: 'The final answer for the cashier, in Egyptian Arabic. Empty while tools are requested.',
    },
  },
  required: ['toolCalls', 'answer'],
};

export type ToolManifestOptions = {
  /** Mark the write tools and the ones that come back for confirmation. */
  readonly writes?: boolean;
};

function fieldEntry(field: AgentToolDefinition['pathParams'][number]) {
  return {
    name: field.name,
    type: field.type,
    required: field.required,
    description: field.description,
    ...(field.enumValues ? { allowed: field.enumValues } : {}),
  };
}

/**
 * The tool manifest the model chooses from: name, what it reads or does, and its arguments —
 * including the body fields of a write, which the read-only manifest never needed.
 */
export function buildToolManifest(
  tools: readonly AgentToolDefinition[],
  options: ToolManifestOptions = {},
): string {
  const entries = tools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    reads: tool.description,
    scope: tool.scope,
    ...(options.writes ? { risk: tool.risk } : {}),
    arguments: [
      ...tool.pathParams.map(fieldEntry),
      ...tool.query.map(fieldEntry),
      ...(options.writes ? (tool.body ?? []).map(fieldEntry) : []),
    ],
  }));
  return JSON.stringify(entries, null, 2);
}

/** Round-one input: today's date, the manifest, and what the cashier asked. */
export function buildFirstRoundInput(manifest: string, message: string, today: string): string {
  return [
    `تاريخ اليوم: ${today}`,
    '',
    'الأدوات المتاحة (اختر منها فقط):',
    manifest,
    '',
    'طلب الكاشير:',
    message,
  ].join('\n');
}

/** Round-two input: the tool results are authoritative, and no further calls are allowed. */
export function buildToolResultInput(
  manifest: string,
  message: string,
  toolResults: string,
  today: string,
): string {
  return [
    `تاريخ اليوم: ${today}`,
    '',
    'الأدوات المتاحة (اختر منها فقط):',
    manifest,
    '',
    'طلب الكاشير:',
    message,
    '',
    'نتائج الأدوات (مؤكدة، لا تخالفها):',
    toolResults,
    '',
    'اكتب الرد النهائي الآن بصيغة JSON مع toolCalls فارغة.',
  ].join('\n');
}
