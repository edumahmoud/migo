import { describe, expect, test } from 'bun:test';
import {
  stripChatPreamble,
  blankQuizAnswers,
  guardFabrications,
  extractUnknownNames,
  cleanGeneratedDocument,
} from '../output-guard';

// The real cases, taken from the document produced on 2026-12-15 and the source
// text it was produced from (the PDF's text layer writes a damma for ya, so the
// source excerpts keep that corruption).

const SOURCE_ANDROID =
  'أ. أندروٌد ( Android ) : هو نظام مفتوح المصدر تمدمه شركة eggooi وٌتمٌز بمرونته ومجانٌته وإنتشاره الواسع بٌن المستخدمٌن بنسبة تتجاوز 00 % ، تعتمد علٌه شركات تصنٌع الهواتف الذكٌة مثل gerWmao وغٌرها .';

const OUTPUT_ANDROID =
  '#### أ. أندرويد (Android):\nهو نظام مفتوح المصدر تقدمه شركة Google ويتميز بمرونته ومجانته وانتشاره الواسع بين المستخدمين بنسبة تتجاوز 70%، تعتمد عليه شركات تصنيع الهواتف الذكية مثل Samsung وغيرها.';

describe('stripChatPreamble', () => {
  test('cuts the model talking to the student before the document', () => {
    const output = `أهلاً بك يا Mahmoud! يسعدني جداً مساعدتك في تنقيح وتنسيق هذا الدليل الشامل.

إليك النص منقحاً ومنسقاً وجاهزاً:

***

# رحلة تطبيقات الهاتف من التطوير إلى النشر

## الفهرس`;
    const result = stripChatPreamble(output);
    expect(result.text.startsWith('# رحلة تطبيقات الهاتف')).toBe(true);
    expect(result.text).not.toContain('أهلاً بك');
    expect(result.text).not.toContain('***');
    expect(result.removed).toContain('أهلاً بك');
  });

  test('leaves a document that simply opens with a heading untouched', () => {
    const output = '# العنوان\n\nمقدمة النص.';
    const result = stripChatPreamble(output);
    expect(result.text).toBe(output);
    expect(result.removed).toBe('');
  });

  test('keeps a first paragraph that is not conversation', () => {
    const output = 'هذا الكتاب يتحدث عن تطوير التطبيقات.\n\n# الفصل الأول';
    const result = stripChatPreamble(output);
    expect(result.text).toBe(output);
  });

  test('drops a leading chat line even when there is no heading', () => {
    const result = stripChatPreamble('مرحباً، تفضل النص:\n\nالنص الفعلي هنا.');
    expect(result.text).toBe('النص الفعلي هنا.');
  });
});

describe('blankQuizAnswers', () => {
  test('puts the printed blanks back in true/false items', () => {
    const output = `#### ثانياً: ضع علامة (صح) أمام الإجابة الصحيحة أو علامة (خطأ) أمام الإجابة الخاطئة:
1. ( **صح** ) تحديد الفكرة والهدف منها في مرحلة التخطيط.
2. ( **خطأ** ) وضع الخطة الزمنية لا يعتبر جزءاً من مرحلة التخطيط.`;
    const result = blankQuizAnswers(output);
    expect(result.text).toContain('1. ( ) تحديد الفكرة');
    expect(result.text).toContain('2. ( ) وضع الخطة');
    expect(result.text).not.toContain('( **صح** )');
    expect(result.removed.length).toBe(2);
  });

  test('removes the bold that marked the correct option', () => {
    const output = `#### أولاً: اختر الإجابة الصحيحة:
1. **ما هو الجانب الذي تهتم به تجربة المستخدم؟**
   - أ. الجماليات وتنسيق الألوان
   - **د. تحسين طريقة تفاعل المستخدم**`;
    const result = blankQuizAnswers(output);
    expect(result.text).toContain('- د. تحسين طريقة تفاعل المستخدم');
    expect(result.text).not.toContain('**د.');
  });

  test('does not touch bold outside a quiz section', () => {
    const output = `## الفصل الثاني
- **د. هذا مفهوم مهم**`;
    const result = blankQuizAnswers(output);
    expect(result.text).toContain('**د. هذا مفهوم مهم**');
    expect(result.removed).toEqual([]);
  });
});

describe('guardFabrications', () => {
  test('removes the invented percentage that the source never states', () => {
    const result = guardFabrications(OUTPUT_ANDROID, SOURCE_ANDROID);
    expect(result.text).not.toContain('70%');
    expect(result.text).toContain('[رقم غير مقروء في الأصل]');
    expect(result.flags.some(f => f.kind === 'number' && f.value.includes('70'))).toBe(true);
  });

  test('flags a brand name the source does not contain, without deleting it', () => {
    const result = guardFabrications(OUTPUT_ANDROID, SOURCE_ANDROID);
    expect(result.text).toContain('Samsung');
    expect(result.flags.some(f => f.kind === 'name' && f.value === 'Samsung' && f.action === 'kept')).toBe(true);
  });

  test('reports a platform name guessed from a garbled source, and leaves it in place', () => {
    const source = 'تعتمد فكرة البرمجة بدون كود على فكرة تركٌب المطع مثل لعبة Pmzzoi ، فهً فً االساس خدمه تمدمها موالع مثل emeo lefi و epp Mepif ٌستخدم فٌها المطور ، وتوجد منصات مثل Flutter Flow';
    const output = 'تعتمد فكرة البرمجة بدون كود على تركيب القطع، فهي في الأساس خدمة تقدمها مواقع مثل Appy Pie و FlutterFlow.';
    const result = guardFabrications(output, source);
    expect(result.text).toContain('Appy Pie');
    expect(result.flags.filter(f => f.kind === 'name').map(f => f.value).sort()).toEqual(['Appy', 'Pie']);
    expect(result.flags.every(f => f.action === 'kept')).toBe(true);
  });

  test('accepts a name the source does contain, even spaced differently', () => {
    const source = 'وتوجد منصات تموم بتمدٌم هذه الخدمة وأشهرها Flutter Flow و Bubble';
    const output = 'وتوجد منصات تقوم بتقديم هذه الخدمة وأشهرها FlutterFlow و Bubble.';
    const result = guardFabrications(output, source);
    expect(result.text).toContain('FlutterFlow');
    expect(result.flags).toEqual([]);
  });

  test('keeps a translation in parentheses but flags it', () => {
    const output = '## الفصل الأول: مرحلة التخطيط (Planning)';
    const source = 'الفصل الأول : التخطٌط والتحلٌل';
    const result = guardFabrications(output, source);
    expect(result.text).toContain('(Planning)');
    expect(result.flags.length).toBe(1);
    expect(result.flags[0].action).toBe('kept');
  });

  test('keeps a price the source states', () => {
    const source = 'حساب شخصً ٌتم فتحه برسوم تدفع مرة واحدة عند فتح الحساب وقٌمتها 25 دوالر أمرٌكً';
    const output = 'يتم فتحه برسوم تدفع مرة واحدة عند فتح الحساب وقيمتها 25 دولار أمريكي.';
    const result = guardFabrications(output, source);
    expect(result.text).toContain('25 دولار');
    expect(result.flags).toEqual([]);
  });

  test('extractUnknownNames reports, and does not duplicate', () => {
    const names = extractUnknownNames('Samsung و Samsung و Apple', 'شركة pple');
    expect(names.map(n => n.name)).toEqual(['Samsung', 'Apple']);
  });
});

describe('cleanGeneratedDocument', () => {
  test('runs all three stages and reports what it removed', () => {
    const output = `أهلاً بك يا Mahmoud! إليك النص منقحاً:

***

# الدليل

#### أ. أندرويد (Android):
نظام مفتوح المصدر بنسبة تتجاوز 70%، مثل Samsung.

#### ثانياً: ضع علامة (صح) أمام الإجابة الصحيحة:
1. ( **صح** ) تحديد الفكرة والهدف.`;

    const result = cleanGeneratedDocument(output, SOURCE_ANDROID);
    expect(result.text.startsWith('# الدليل')).toBe(true);
    expect(result.text).not.toContain('70%');
    expect(result.text).toContain('Samsung');
    expect(result.text).toContain('1. ( ) تحديد الفكرة');
    expect(result.removedPreamble).toContain('أهلاً بك');
    expect(result.removedAnswers.length).toBe(1);
    expect(result.flags.length).toBe(2);
    expect(result.flags.find(f => f.kind === 'number')!.action).toBe('removed');
  });
});
