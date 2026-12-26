import { sql } from "database";

export const visibleTo = (viewerId: string) => sql<boolean>`(
  case when comments.author_id = ${viewerId} then
    comments.state in ('published', 'waiting', 'unsent', 'removed')
    or (comments.state = 'refused' and comments.answered_late)
  else
    comments.state = 'published'
    and not exists (
      select 1 from user_blocks b
      where (b.blocker_id = ${viewerId} and b.blocked_id = comments.author_id)
        or (b.blocker_id = comments.author_id and b.blocked_id = ${viewerId})
    )
    and not exists (
      select 1 from moderation_reports r
      where r.comment_id = comments.id
        and r.reporter_id = ${viewerId}
        and r.reason <> 'worried'
    )
  end
)`;
