'use client';

import { tr } from '@/lib/tr';
import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  Settings,
  Loader2,
  CheckCircle2,
  Clock,
  Shuffle,
  RotateCcw,
  Eye,
  EyeOff,
  BookOpen,
  Target,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';
import type { Quiz } from '@/lib/types';

// -------------------------------------------------------
// Types
// -------------------------------------------------------
interface QuizSettingsModalProps {
  quiz: Quiz;
  open: boolean;
  onClose: () => void;
  onUpdate: (updates: Partial<Quiz>) => void;
}

// -------------------------------------------------------
// Animation variants
// -------------------------------------------------------
const sectionVariants = {
  hidden: { opacity: 0, y: 8 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { delay: i * 0.08, duration: 0.3, ease: 'easeOut' as const },
  }),
};

// -------------------------------------------------------
// Toggle Switch Sub-component (uses shadcn/ui Switch for RTL support)
// -------------------------------------------------------
function ToggleSwitch({
  label,
  description,
  icon,
  checked,
  onChange,
  disabled,
  dir,
}: {
  label: string;
  description?: string;
  icon?: React.ReactNode;
  checked: boolean;
  onChange: (val: boolean) => void;
  disabled?: boolean;
  dir: 'rtl' | 'ltr';
}) {
  return (
    <div className="flex items-center justify-between rounded-lg border bg-card p-3 gap-3" dir={dir}>
      <div className="flex items-center gap-2.5 min-w-0">
        {icon && (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-teal-100 dark:bg-teal-800/40">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{label}</p>
          {description && (
            <p className="text-xs text-muted-foreground mt-0.5 truncate">{description}</p>
          )}
        </div>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className="data-[state=checked]:bg-teal-600"
      />
    </div>
  );
}

// -------------------------------------------------------
// Component
// -------------------------------------------------------
export default function QuizSettingsModal({
  quiz,
  open,
  onClose,
  onUpdate,
}: QuizSettingsModalProps) {
  const { t, direction } = useTranslations();
  const [allowRetake, setAllowRetake] = useState(quiz.allow_retake ?? true);
  const [showResults, setShowResults] = useState(quiz.show_results ?? true);
  const [showReview, setShowReview] = useState(quiz.show_review ?? true);
  const [shuffleQuestions, setShuffleQuestions] = useState(quiz.shuffle_questions ?? true);
  const [duration, setDuration] = useState(quiz.duration?.toString() ?? '');
  // v63: pass_threshold + is_gate
  const [passThreshold, setPassThreshold] = useState<string>(
    quiz.pass_threshold != null ? String(quiz.pass_threshold) : ''
  );
  const [isGate, setIsGate] = useState<boolean>(quiz.is_gate ?? false);
  const [requireBio, setRequireBio] = useState<boolean>(quiz.require_bio ?? false);
  const [requireFace, setRequireFace] = useState<boolean>(quiz.require_face ?? false);
  const [questionsPerPage, setQuestionsPerPage] = useState<string>(quiz.questions_per_page != null ? String(quiz.questions_per_page) : '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const updates: Record<string, unknown> = {
        allow_retake: allowRetake,
        show_results: showResults,
        show_review: showReview,
        is_gate: isGate,
        require_bio: requireBio,
        require_face: requireFace,
        questions_per_page: (() => { const n = parseInt(questionsPerPage, 10); return n > 1 ? Math.min(n, 50) : null; })(),
        // NOTE: shuffle_questions is NOT a DB column — it's client-side only.
        // We do NOT send it to the server. The quiz-view.tsx handles shuffling locally.
      };

      const dur = parseInt(duration, 10);
      if (!isNaN(dur) && dur > 0) {
        updates.duration = dur;
      } else if (duration === '') {
        updates.duration = null;
      }

      // v63: pass_threshold (allow empty = null = no gate)
      if (passThreshold === '') {
        updates.pass_threshold = null;
      } else {
        const pt = parseInt(passThreshold, 10);
        if (!isNaN(pt) && pt >= 0 && pt <= 100) {
          updates.pass_threshold = pt;
        }
      }

      const res = await fetch('/api/quizzes', {
        method: 'PUT',
        headers: await getCachedAuthHeaders(),
        body: JSON.stringify({ quizId: quiz.id, updates }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        // Merge the local shuffle setting with the server response
        const updatedQuiz = { ...data.data, shuffle_questions: shuffleQuestions } as Partial<Quiz>;
        toast.success(t('quiz.quizUpdated'));
        onUpdate(updatedQuiz);
        onClose();
      } else {
        toast.error(data.error || t('common.unexpectedError'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }} key={quiz.id}>
      <DialogContent className="sm:max-w-md max-h-[85vh] overflow-y-auto" dir={direction}>
        <DialogHeader className="text-end">
          <DialogTitle className="flex items-center gap-2 text-end">
            <Settings className="h-5 w-5 text-teal-600" />
            {t('quiz.quizSettings')}
          </DialogTitle>
          <DialogDescription className="text-end">
            {t('quiz.editQuiz')}: &quot;{quiz.title}&quot;
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* ── Quiz Info ── */}
          <motion.div
            className="rounded-lg bg-teal-50/70 dark:bg-teal-900/20 border border-teal-100 p-3"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
            custom={0}
          >
            <p className="text-xs text-teal-600 dark:text-teal-500 mb-1">{t('quiz.quiz')}</p>
            <p className="text-sm font-medium text-teal-800 dark:text-teal-500 truncate">{quiz.title}</p>
            <p className="text-xs text-teal-600/70 mt-1">
              {quiz.questions?.length || 0} {t('quiz.question')}
            </p>
          </motion.div>

          {/* ── Toggles Section ── */}
          <motion.div
            className="space-y-3"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
            custom={1}
          >
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-teal-600" />
              <h3 className="text-sm font-semibold text-foreground">{t('quiz.quizSettings')}</h3>
            </div>

            <div>
              <Label className="text-xs font-medium mb-1 block">
                {direction === 'rtl' ? 'عدد الأسئلة في كل صفحة (فارغ = سؤال واحد في كل مرة، ويعمل فقط لو الاختبار أكتر من ٥ أسئلة)' : 'Questions per page (empty = one at a time; applies only to quizzes with more than 5 questions)'}
              </Label>
              <Input
                type="number"
                min={2}
                max={50}
                value={questionsPerPage}
                onChange={(e) => setQuestionsPerPage(e.target.value)}
                disabled={saving}
                dir="ltr"
                placeholder={direction === 'rtl' ? 'مثال: 5' : 'e.g. 5'}
              />
            </div>

            <ToggleSwitch
              label={t('quiz.showResults')}
              description={t('quiz.showResultsDesc')}
              icon={<Eye className="h-4 w-4 text-teal-600 dark:text-teal-500" />}
              checked={showResults}
              onChange={setShowResults}
              disabled={saving}
              dir={direction}
            />

            <ToggleSwitch
              label={t('quiz.showReview')}
              description={t('quiz.showReviewDesc')}
              icon={<BookOpen className="h-4 w-4 text-teal-600 dark:text-teal-500" />}
              checked={showReview}
              onChange={setShowReview}
              disabled={saving}
              dir={direction}
            />

            <ToggleSwitch
              label={t('quiz.allowRetake')}
              description={t('quiz.allowRetakeDesc')}
              icon={<RotateCcw className="h-4 w-4 text-teal-600 dark:text-teal-500" />}
              checked={allowRetake}
              onChange={setAllowRetake}
              disabled={saving}
              dir={direction}
            />

            <ToggleSwitch
              label={tr('التحقق بالكاميرا (الوجه)', 'Camera check (face)')}
              description={tr('يجب أن يتحقق الطالب من وجهه قبل فتح الاختبار. بدون التحقق لا يمكن الدخول، ولا استثناء.', 'Students must verify their face before opening the exam. No check, no entry, no exceptions.')}
              icon={<span className="text-sm">🙂</span>}
              checked={requireFace}
              onChange={setRequireFace}
              disabled={saving}
              dir={direction}
            />

            <ToggleSwitch
              label={tr('اختبار رسمي: تأكيد بالبصمة', 'Official exam: fingerprint confirmation')}
              description={tr('يؤكّد الطالب على التطبيق ببصمته عند البدء وعند التسليم. إذا لم توجد بصمة يُسجَّل الدخول كغير مؤكَّد ولا يُمنع.', 'Students on the app confirm with their fingerprint at start and submit. Without a fingerprint it is recorded as unconfirmed and not blocked.')}
              icon={<span className="text-sm">🔐</span>}
              checked={requireBio}
              onChange={setRequireBio}
              disabled={saving}
              dir={direction}
            />

            <ToggleSwitch
              label={t('quiz.shuffleQuestions')}
              description={t('quiz.shuffleOptions')}
              icon={<Shuffle className="h-4 w-4 text-teal-600 dark:text-teal-500" />}
              checked={shuffleQuestions}
              onChange={setShuffleQuestions}
              disabled={saving}
              dir={direction}
            />
          </motion.div>

          <Separator />

          {/* ── Duration Section ── */}
          <motion.div
            className="space-y-3"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
            custom={2}
          >
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-teal-600" />
              <h3 className="text-sm font-semibold text-foreground">{t('quiz.quizDuration')}</h3>
            </div>

            <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-teal-100 dark:bg-teal-800/40">
                <Clock className="h-4 w-4 text-teal-600 dark:text-teal-500" />
              </div>
              <div className="flex-1">
                <Label className="text-sm text-muted-foreground">{t('quiz.duration')}</Label>
                <p className="text-[10px] text-muted-foreground/70">{t('quiz.noDuration')}</p>
              </div>
              <Input
                type="number"
                min="1"
                max="180"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                placeholder="—"
                className="w-20 text-center"
                dir="ltr"
                disabled={saving}
              />
            </div>
          </motion.div>

          {/* v63: Pass Threshold & Gate Section */}
          <motion.div
            className="space-y-3"
            variants={sectionVariants}
            initial="hidden"
            animate="visible"
            custom={3}
          >
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-teal-600" />
              <h3 className="text-sm font-semibold text-foreground">
                {t('quiz.passThresholdLabel') || 'Pass Threshold'}
              </h3>
            </div>

            <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-teal-100 dark:bg-teal-800/40">
                <Target className="h-4 w-4 text-teal-600 dark:text-teal-500" />
              </div>
              <div className="flex-1">
                <Label className="text-sm text-muted-foreground">
                  {t('quiz.passThresholdLabel') || 'Pass Threshold'} (%)
                </Label>
                <p className="text-[10px] text-muted-foreground/70">
                  {t('quiz.passThresholdHint') || 'Minimum passing score (0-100). Leave empty for no gate.'}
                </p>
              </div>
              <Input
                type="number"
                min="0"
                max="100"
                value={passThreshold}
                onChange={(e) => setPassThreshold(e.target.value)}
                placeholder="—"
                className="w-20 text-center"
                dir="ltr"
                disabled={saving}
              />
            </div>

            <ToggleSwitch
              label={t('quiz.isGate') || 'Progression Gate'}
              description={t('quiz.isGateHint') || 'When enabled, students must pass this quiz to advance to the next lesson.'}
              icon={<CheckCircle2 className="h-4 w-4 text-teal-600 dark:text-teal-500" />}
              checked={isGate}
              onChange={setIsGate}
              disabled={saving}
              dir={direction}
            />
          </motion.div>
        </div>

        <DialogFooter className="flex-row-reverse gap-2 sm:gap-2">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-teal-600 hover:bg-teal-700 text-white gap-2"
          >
                {saving ? (
              <span className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('common.loading')}...
              </span>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4" />
                {t('common.save')}
              </>
            )}
          </Button>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={saving}
            className="border-teal-300 text-teal-700 hover:bg-teal-50 hover:text-teal-700 dark:text-teal-500 dark:border-teal-900/60 dark:hover:bg-teal-900/20 dark:hover:text-teal-500"
          >
            {t('common.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
