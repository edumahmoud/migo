import { describe, expect, test } from 'bun:test';
import { evaluateCompletionAnswer, parseEvaluateVerdict, termsAreEquivalent } from '@/lib/ai/provider-manager';
import { EVALUATE_SYSTEM, EXPLAIN_SYSTEM } from '@/lib/ai/prompts';

/**
 * Fill-in-the-blank (أكمل) grading must judge meaning, not script.
 *
 * Regression for the 2026-12-16 report from the platform owner: on real quiz questions
 * «prototype» was marked wrong against «التصميم المبدئي» and «Api» against
 * «واجهات برمجة التطبيقات», and the explanation then lectured him about answering in Arabic.
 * A genuinely wrong answer must still be wrong.
 */

describe('a correct answer in the other language is correct', () => {
  test('prototype = التصميم المبدئي', () => {
    expect(termsAreEquivalent('prototype', 'التصميم المبدئي')).toBe(true);
    expect(termsAreEquivalent('التصميم المبدئي', 'prototype')).toBe(true);
  });

  test('Api = واجهات برمجة التطبيقات', () => {
    expect(termsAreEquivalent('Api', 'واجهات برمجة التطبيقات')).toBe(true);
    expect(termsAreEquivalent('واجهات برمجة التطبيقات', 'Api')).toBe(true);
  });

  test('abbreviation, casing, hyphen and spelling variants still match', () => {
    expect(termsAreEquivalent('API', 'api')).toBe(true);
    expect(termsAreEquivalent('wire-framing', 'wireframe')).toBe(true);
    expect(termsAreEquivalent('recieve', 'receive')).toBe(true);
    expect(termsAreEquivalent('التشفير', 'encryption')).toBe(true);
  });
});

describe('the grader itself, not the model, decides these two', () => {
  // No AI key is configured in this test run, so any model call would throw:
  // a true verdict here proves the local term matcher decided it.
  test('prototype against التصميم المبدئي is correct', async () => {
    const question = 'ما هو النموذج الأولي الذي يُبنى لاختبار الفكرة قبل التنفيذ الكامل؟';
    await expect(evaluateCompletionAnswer(question, 'التصميم المبدئي', 'prototype')).resolves.toBe(true);
  });

  test('Api against واجهات برمجة التطبيقات is correct', async () => {
    const question = 'ما الذي يسمح لتطبيقين مختلفين بالتواصل وتبادل البيانات؟';
    await expect(evaluateCompletionAnswer(question, 'واجهات برمجة التطبيقات', 'Api')).resolves.toBe(true);
  });
});

describe('a wrong answer is still wrong', () => {
  test('an unrelated concept does not match', () => {
    expect(termsAreEquivalent('التصميم المبدئي', 'قاعدة بيانات')).toBe(false);
    expect(termsAreEquivalent('prototype', 'قاعدة البيانات')).toBe(false);
    expect(termsAreEquivalent('prototype', 'deployment')).toBe(false);
  });

  test('the grader verdict reads a negation as false', () => {
    expect(parseEvaluateVerdict('false')).toBe(false);
    expect(parseEvaluateVerdict('غير صحيح')).toBe(false);
    expect(parseEvaluateVerdict('الإجابة غير صحيحة')).toBe(false);
    expect(parseEvaluateVerdict('true')).toBe(true);
    expect(parseEvaluateVerdict('صحيح')).toBe(true);
  });
});

describe('feedback is neutral', () => {
  test('the grader prompt accepts the English term and the abbreviation explicitly', () => {
    expect(EVALUATE_SYSTEM).toContain('prototype');
    expect(EVALUATE_SYSTEM).toContain('API');
    expect(EVALUATE_SYSTEM).toContain('واجهات برمجة التطبيقات');
    expect(EVALUATE_SYSTEM).toContain('التصميم المبدئي');
    expect(EVALUATE_SYSTEM).toContain('ممنوع أن تكون الإجابة خاطئة بسبب لغتها');
  });

  test('the explanation prompt does not greet, name or lecture the student', () => {
    const prompt = EXPLAIN_SYSTEM('محمود');
    expect(prompt).not.toContain('بلطف');
    expect(prompt).not.toContain('ابدأ بمخاطبة');
    expect(prompt).not.toContain('كن مشجعاً');
    expect(prompt).toContain('لا تحية');
    expect(prompt).toContain('لا لوم');
  });
});
