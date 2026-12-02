import { describe, expect, it } from 'vitest';

import { buildCommentNoticePayload, commentCanonicalBody } from '../src/nextore/comment-notify.js';
import { sunsetCanonicalBody } from '../src/nextore/share/sunset-notices.js';

/**
 * These literals are pinned identically in
 * NexToreDesignerModuleTest/UnitTests/DesignerCommentNotificationContractTests.cs.
 * The module used to encode numbers and booleans without base64url, which made
 * every signed call fail while the secret equality probe still said "consistent".
 */
describe('notification canonical wire contract', () => {
  it('encodes every comment field with base64url', () => {
    const payload = buildCommentNoticePayload({
      projectId: 'p_probe',
      commentId: 'c_probe',
      authorMemberId: 1,
      isReply: false,
      projectName: 'probe',
      commentText: 'probe',
      createdAt: '2026-12-02T00:00:00Z',
      recipientIds: [],
    });

    expect(commentCanonicalBody('cmt_probe_a1', '999999999', payload)).toBe([
      'event_id=Y210X3Byb2JlX2Ex',
      'project_id=cF9wcm9iZQ',
      'nextore_project_id=OTk5OTk5OTk5',
      'comment_id=Y19wcm9iZQ',
      'author_member_id=MQ',
      'is_reply=MA',
      'project_name=cHJvYmU',
      'comment_text=cHJvYmU',
      'created_at=MjAyNi0xMi0wMlQwMDowMDowMFo',
      'recipient_ids=',
      'idempotency_key=cF9wcm9iZTpjX3Byb2Jl',
    ].join('\n'));
  });

  it('encodes the numeric owner id in a sunset notice', () => {
    expect(sunsetCanonicalBody('sun_probe', {
      linkId: 'l_probe',
      bucket: 't7',
      ownerMemberId: 7,
      projectName: 'probe',
      expiresAt: '2026-12-09T00:00:00Z',
      deepLink: 'https://example.test/s',
    })).toBe([
      'event_id=c3VuX3Byb2Jl',
      'link_id=bF9wcm9iZQ',
      'bucket=dDc',
      'owner_member_id=Nw',
      'project_name=cHJvYmU',
      'expires_at=MjAyNi0xMi0wOVQwMDowMDowMFo',
      'deep_link=aHR0cHM6Ly9leGFtcGxlLnRlc3Qvcw',
    ].join('\n'));
  });
});