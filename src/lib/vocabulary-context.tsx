'use client';

import { createContext, useContext } from 'react';

/**
 * Whose words this part of the screen speaks.
 *
 * A course is the teacher's: a student inside a مدرس's course reads دروس and حصص,
 * and inside a مدرب's course reads محاضرات and كورسات — even though the student's own
 * account has no title at all. The course page puts the owner's title here; the
 * translation layer reads it. With no provider, a teacher reads their own title and
 * everyone else reads the canonical wording, because a shared list of several courses
 * has no single owner to follow.
 */
const VocabularyTitleContext = createContext<string | null | undefined>(undefined);

export function VocabularyTitleProvider({
  titleId,
  children,
}: {
  titleId: string | null | undefined;
  children: React.ReactNode;
}) {
  // No title to follow: leave the context absent so a teacher still reads their own.
  if (titleId === undefined) return <>{children}</>;
  return (
    <VocabularyTitleContext.Provider value={titleId}>
      {children}
    </VocabularyTitleContext.Provider>
  );
}

/** `undefined` means no provider above; `null` means the owner has no title. */
export function useVocabularyTitle(): string | null | undefined {
  return useContext(VocabularyTitleContext);
}
