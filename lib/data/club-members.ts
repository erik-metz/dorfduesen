/** Filters that keep the store review account out of member lists, rankings and club totals. */
export const clubMember = { role: { not: 'REVIEWER' } };
export const byClubMember = { user: clubMember };
