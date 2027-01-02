import { z } from 'zod'

// Only a local owner may install these literal interactions. The candidate cannot
// supply code, URLs, CSS, arbitrary Playwright options or a second origin.
const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[^\x00-\x1f\x7f]+$/)
const target = z.strictObject({
  role: z.enum([
    'button',
    'textbox',
    'combobox',
    'heading',
    'dialog',
    'checkbox',
    'link',
    'status',
    'label',
    'text',
  ]),
  name: label,
})
const action = z.discriminatedUnion('action', [
  target.extend({ action: z.literal('click') }),
  target.extend({ action: z.literal('visible') }),
  target.extend({ action: z.literal('hidden') }),
  target.extend({ action: z.literal('fill'), value: label }),
  target.extend({ action: z.literal('select'), value: label }),
  target.extend({ action: z.literal('value'), value: label }),
  z.strictObject({ action: z.literal('reload') }),
])
// A locator probe exercises just the specified literal locator in Chromium.
// Mask it in a trusted template digest so no assertion can change on rework.
export const locatorContract = z.strictObject({
  path: z
    .string()
    .max(150)
    .regex(/^tests\/browser\/[a-zA-Z0-9_-]+\.spec\.ts$/),
  template: z.string().regex(/^[0-9a-f]{64}$/),
  fields: z
    .array(
      z.strictObject({
        variable: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/),
        name: label.regex(/^[\p{L}\p{N} _-]+$/u),
      }),
    )
    .min(1)
    .max(6)
    .refine((xs) => new Set(xs.map((x) => x.variable)).size === xs.length),
})
export const webPolicy = z.strictObject({
  version: z.literal(1),
  app: z.enum(['pineoffice', 'start']),
  steps: z
    .array(action)
    .min(1)
    .max(32)
    .refine(
      (xs) => xs.some((x) => x.action === 'visible' || x.action === 'value'),
      '浏览器验收须包含正向断言。',
    ),
  probe: locatorContract.optional(),
})
export type WebPolicy = z.infer<typeof webPolicy>
export type WebStep = WebPolicy['steps'][number]
