/*
 * The address of the Sessions page, so that a reload and Back show the same:
 *   /sessions                       all folders
 *   /sessions/f/<folderId>          one folder, "unsorted" for "Not sorted yet", "done" for the done folders
 *   ?session=<id>                   the chat of a session in the right column
 *   ?session=new&in=<folderId>      the form for a new session in that folder. "in" stays while the user looks at
 *                                   other folders, for example to drag a session from there into the form.
 */
export const SESSIONS_ROUTE = '/sessions';
export const FOLDER_ROUTE = '/sessions/f/:folderId';
export const UNSORTED = 'unsorted';
/** The list of the folders that the user marked as done. Also the target of a folder dragged onto "Done". */
export const DONE = 'done';
export const NEW_SESSION = 'new';

/** "chat" is { session, in } as in the address, or empty for a page without a chat. */
export function sessionsPath(folderId, chat = {}) {
  const path = folderId ? `${SESSIONS_ROUTE}/f/${encodeURIComponent(folderId)}` : SESSIONS_ROUTE;
  const params = {};
  if (chat.session) params.session = chat.session;
  if (chat.session === NEW_SESSION && chat.in) params.in = chat.in;
  const search = new URLSearchParams(params).toString();
  return search ? `${path}?${search}` : path;
}

/**
 * Reads what the address shows. "folderId" is a folder id, UNSORTED or null for the overview.
 * "chat" is null, { kind: 'new', folderId } (folderId can be null) or { kind: 'session', id }.
 * "chatParams" are the values that a link to another folder keeps, so that the chat stays open.
 */
export function readAddress(folderIdParam, searchParams) {
  const folderId = folderIdParam?.trim() || null;
  const session = searchParams.get('session')?.trim() || '';
  if (!session) return { folderId, chat: null, chatParams: {} };
  if (session === NEW_SESSION) {
    const formFolder = searchParams.get('in')?.trim() || (folderId !== UNSORTED ? folderId : null);
    return {
      folderId,
      chat: { kind: 'new', folderId: formFolder },
      chatParams: { session, ...(formFolder && { in: formFolder }) },
    };
  }
  return { folderId, chat: { kind: 'session', id: session }, chatParams: { session } };
}
