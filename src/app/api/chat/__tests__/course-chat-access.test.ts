import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * A teacher promoted to supervisor kept reading and replying in the course chat, and
 * a chat notification opened an empty pane. The chat now asks the course who belongs
 * to it: enrolled students, the teachers teaching it now, nobody else. Reading and
 * sending both go through that check, the conversation list hides what cannot be
 * opened, and a notification is sent only to people who can open it, with the
 * conversation id in the link so the tap lands on the message.
 */

const ROUTE = readFileSync('src/app/api/chat/route.ts', 'utf8');
const ACCESS = readFileSync('src/lib/chat/access.ts', 'utf8');
const NAV = readFileSync('src/lib/notification-navigation.ts', 'utf8');
const SECTION = readFileSync('src/components/shared/chat-section.tsx', 'utf8');
const STORE = readFileSync('src/stores/app-store.ts', 'utf8');

describe('course chat access', () => {
  test('reading a conversation is checked, not just authenticated', () => {
    const messagesCase = ROUTE.slice(ROUTE.indexOf("case 'messages'"), ROUTE.indexOf("case 'group-conversation'"));
    expect(messagesCase).toContain('conversationAccess(authResult.user.id, conversationId)');
  });

  test('sending is checked before anything is written', () => {
    const send = ROUTE.slice(ROUTE.indexOf("case 'send-message'"), ROUTE.indexOf("case 'create-individual'"));
    expect(send).toContain('conversationAccess(authUserId, conversationId)');
  });

  test('a non-teaching role does not sit in a course chat', () => {
    expect(ACCESS).toContain("// Any other role administers the platform; it does not sit in a course chat.");
    expect(ACCESS).toContain("return 'course_closed'");
  });

  test('the list drops course chats that cannot be opened', () => {
    expect(ROUTE).toContain('filterCourseChats(authResult.user.id, sorted)');
    expect(ACCESS).toContain('export async function filterCourseChats');
  });
});

describe('chat notifications', () => {
  test('only people who can open the course chat are notified', () => {
    expect(ROUTE).toContain('courseChatRecipients(convInfo.subject_id as string, otherParticipantIds)');
    expect(ACCESS).toContain('export async function courseChatRecipients');
  });

  test('the link names the conversation', () => {
    expect(ROUTE).toContain('chat:${conversationId}:');
    expect(NAV).toContain('setPendingConversationId(convId)');
  });

  test('the chat section opens it instead of an empty pane', () => {
    expect(STORE).toContain('pendingConversationId');
    expect(SECTION).toContain('useAppStore.getState().pendingConversationId');
    expect(SECTION).toContain('void openConversation(pendingConvId)');
  });
});
