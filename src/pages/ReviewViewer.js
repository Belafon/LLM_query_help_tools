import React, { useState, useEffect, useCallback, useContext, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkReview, { TOC_LABEL_PRIORITY, decisionKeyOf, labelColor } from './remarkReview';
import { BACKEND_URL } from '../config/backend';
import { ReviewDecision, ReviewDecisionContext } from './ReviewDecision';
import ReviewChatPanel from './ReviewChatPanel';
import './reviewLabels.css';
import './ReviewViewer.css';

// How often the review folder is checked for new or updated reports (agents may still be writing them)
const POLL_INTERVAL_MS = 5000;
const FILES_OPEN_KEY = 'reviewViewer.filesOpen';

const formatTime = (mtime) => new Date(mtime).toLocaleString();

const scrollToElement = (el) => {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // Briefly highlight the target, so it is easy to spot after the jump
  el.classList.remove('jump-flash');
  void el.offsetWidth;
  el.classList.add('jump-flash');
};

const scrollToHeading = (id) => scrollToElement(document.getElementById(id));

// Where a report writes about one PR (?pr=2956 from the work pages): its "###" part, else its row in a task table
function findPullRequestPart(article, pullRequestId) {
  const isLinkToPr = a => new RegExp(`/pullrequest/${pullRequestId}(?!\\d)`).test(a.href) && !/discussionId=/.test(a.href);
  const isInPassing = el => el.closest('.section-needs-you, .section-important-changes');
  const heading = [...article.querySelectorAll('h3[id]')].find(h => !isInPassing(h) && [...h.querySelectorAll('a[href]')].some(isLinkToPr));
  if (heading) return heading;
  const link = [...article.querySelectorAll('a[href]')].find(a => !isInPassing(a) && isLinkToPr(a));
  return link ? link.closest('tr') || link : null;
}

// A "Needs you" row whose decision was already sent gets a mark
function TableRow({ node, ...props }) {
  const { decisions } = useContext(ReviewDecisionContext);
  const key = props['data-decision-key'];
  const isSent = Boolean(key) && decisions.some(decision => decisionKeyOf(decision) === key);
  return <tr {...props} className={[props.className, isSent && 'decision-sent'].filter(Boolean).join(' ') || undefined} />;
}

// A to-do bullet in "Needs you" opens a decision box under it only when asked, because most of them need none
function ListItem({ node, children, ...props }) {
  const { decisions } = useContext(ReviewDecisionContext);
  const [isOpen, setIsOpen] = useState(false);
  const { 'data-decision': decision, ...itemProps } = props;
  if (!decision) return <li {...itemProps}>{children}</li>;
  const info = JSON.parse(decision);
  const isSent = decisions.some(sent => decisionKeyOf(sent) === info.key);
  return (
    <li {...itemProps}>
      {children}
      {' '}
      <button type="button" className="decision-link-button decision-open" onClick={() => setIsOpen(!isOpen)}>
        {isOpen ? 'Hide the prompt' : isSent ? 'Prompt sent ✓' : 'Write a prompt'}
      </button>
      {isOpen && <ReviewDecision info={info} />}
    </li>
  );
}

// Links inside the report (#heading-id) scroll to it; others (e.g. Azure DevOps PR pages) open in a new tab
const markdownComponents = {
  a: ({ node, children, href, ...props }) => {
    if (href && href.startsWith('#')) {
      const onClick = (e) => {
        e.preventDefault();
        scrollToHeading(decodeURIComponent(href.slice(1)));
      };
      return <a {...props} href={href} onClick={onClick}>{children}</a>;
    }
    return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  },
  // remarkReview puts an empty "decision-slot" where a decision box belongs
  div: ({ node, ...props }) => {
    if (props.className !== 'decision-slot') return <div {...props} />;
    return <ReviewDecision info={JSON.parse(props['data-decision'])} />;
  },
  tr: TableRow,
  li: ListItem,
};

// Color of a "##" entry: the accent of its section card (see .section-* in the CSS)
const SECTION_COLORS = {
  'needs-you': 'amber',
  'important-changes': 'purple',
  'skipped-drafts': 'gray',
  'run-notes': 'gray',
};

// Color of a "###" entry: the most important label between this heading and the next "##"/"###"
const entryColor = (heading) => {
  const labels = new Set();
  for (let el = heading.nextElementSibling; el && !/^H[23]$/.test(el.tagName); el = el.nextElementSibling) {
    el.querySelectorAll('[data-label]').forEach(badge => labels.add(badge.dataset.label));
  }
  const key = TOC_LABEL_PRIORITY.find(label => labels.has(label));
  return key ? labelColor(key) : null;
};

const readFilesOpen = () => {
  try {
    return localStorage.getItem(FILES_OPEN_KEY) !== 'false';
  } catch (e) {
    return true;
  }
};

const ReviewViewer = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [files, setFiles] = useState([]);
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [filesOpen, setFilesOpen] = useState(readFilesOpen);
  const [toc, setToc] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [decisions, setDecisions] = useState([]);
  // The chat shown on the right: { workspace, session }
  const [chat, setChat] = useState(null);
  const contentRef = useRef(null);
  const articleRef = useRef(null);

  // Without ?file=..., always show the latest review (files are sorted newest first)
  const requestedFile = searchParams.get('file');
  const requestedPr = searchParams.get('pr');
  // Jumps to the requested PR once, not again when the report is read again
  const jumpedTo = useRef('');
  const selectedName = requestedFile || (files[0] && files[0].name) || null;
  const selectedMtime = files.find(f => f.name === selectedName)?.mtime;

  const loadFiles = useCallback(async () => {
    try {
      const response = await fetch(`${BACKEND_URL}/api/reviews`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load reviews');
      setFiles(data.files);
      setError('');
    } catch (e) {
      setError(`Cannot load reviews: ${e.message}. Is the backend running?`);
    }
  }, []);

  useEffect(() => {
    loadFiles();
    const timer = setInterval(loadFiles, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [loadFiles]);

  // Decisions sent from any report, so a box shows what was already sent for its thread or question
  useEffect(() => {
    (async () => {
      try {
        const response = await fetch(`${BACKEND_URL}/api/reviews/decisions`, { cache: 'no-store' });
        if (response.ok) setDecisions((await response.json()).decisions || []);
      } catch (e) {}
    })();
  }, [selectedName]);

  const decisionContext = useMemo(() => ({
    reportName: selectedName || '',
    decisions,
    onSent: decision => setDecisions(list => [...list, decision]),
    openChat: (workspace, session) => setChat({ workspace, session }),
  }), [selectedName, decisions]);

  // Reload the content when another file is selected or the selected file changed on disk
  useEffect(() => {
    if (!selectedName) {
      setReview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`${BACKEND_URL}/api/reviews/${encodeURIComponent(selectedName)}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to load review');
        if (!cancelled) setReview(data);
      } catch (e) {
        if (!cancelled) setError(`Cannot load ${selectedName}: ${e.message}`);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedName, selectedMtime]);

  // Build the table of contents from the rendered "##" and "###" headings
  useEffect(() => {
    if (!articleRef.current) {
      setToc([]);
      return;
    }
    const headings = articleRef.current.querySelectorAll('h2[id], h3[id]');
    setToc(Array.from(headings, h => {
      const level = h.tagName === 'H2' ? 2 : 3;
      const color = level === 2 ? SECTION_COLORS[h.id] || 'blue' : entryColor(h);
      return { id: h.id, text: h.textContent, level, color };
    }));
  }, [review]);

  useEffect(() => {
    if (!requestedPr || !review || !articleRef.current) return;
    const key = `${review.name} ${requestedPr}`;
    if (jumpedTo.current === key) return;
    const part = findPullRequestPart(articleRef.current, requestedPr);
    if (!part) return;
    jumpedTo.current = key;
    scrollToElement(part);
  }, [review, requestedPr]);

  // Highlight the section that is currently at the top of the content
  const updateActiveHeading = useCallback(() => {
    const container = contentRef.current;
    if (!container || toc.length === 0) return;
    const top = container.getBoundingClientRect().top + 80;
    let current = toc[0].id;
    for (const item of toc) {
      const el = document.getElementById(item.id);
      if (el && el.getBoundingClientRect().top <= top) current = item.id;
      else break;
    }
    setActiveId(current);
  }, [toc]);

  useEffect(() => {
    updateActiveHeading();
  }, [updateActiveHeading]);

  // Rows in "Needs you" jump to their details; links inside the row keep working as links
  const onArticleClick = (e) => {
    if (e.target.closest('a, input, button, textarea, select, .decision-box')) return;
    const row = e.target.closest('[data-jump]');
    if (row) scrollToHeading(row.dataset.jump);
  };

  const toggleFiles = () => {
    setFilesOpen(open => {
      try {
        localStorage.setItem(FILES_OPEN_KEY, String(!open));
      } catch (e) {}
      return !open;
    });
  };

  const selectFile = (name) => {
    // Clicking the latest file goes back to "follow latest" mode
    if (files[0] && files[0].name === name) setSearchParams({});
    else setSearchParams({ file: name });
    if (contentRef.current) contentRef.current.scrollTop = 0;
  };

  return (
    <div className="review-viewer">
      {filesOpen && (
        <aside className="review-list">
          <div className="review-list-header">
            <h3>Reviews</h3>
            <button className="review-icon-button" onClick={loadFiles} title="Reload the list">⟳</button>
          </div>
          {files.length === 0 && !error && (
            <div className="review-empty">No reviews in user_data/reviews yet.</div>
          )}
          <ul>
            {files.map((file, index) => (
              <li key={file.name}>
                <button
                  className={`review-list-item ${file.name === selectedName ? 'active' : ''}`}
                  onClick={() => selectFile(file.name)}
                  title={file.name}
                >
                  <span className="review-list-name">{file.name}</span>
                  <span className="review-list-meta">
                    {index === 0 && <span className="review-latest-badge">latest</span>}
                    {formatTime(file.mtime)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}

      {toc.length > 0 && (
        <nav className="review-toc">
          <div className="review-toc-title">Contents</div>
          <ul>
            {toc.map(item => (
              <li key={item.id}>
                <button
                  className={`review-toc-item level-${item.level} ${item.color ? `toc-${item.color}` : ''} ${item.id === activeId ? 'active' : ''}`}
                  onClick={() => scrollToHeading(item.id)}
                  title={item.text}
                >
                  {item.text}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <section className="review-content" ref={contentRef} onScroll={updateActiveHeading}>
        <div className="review-content-header">
          <button
            className="review-icon-button"
            onClick={toggleFiles}
            title={filesOpen ? 'Hide the file list' : 'Show the file list'}
          >
            {filesOpen ? '⟨' : '☰'}
          </button>
          {review && review.name === selectedName && (
            <>
              <span className="review-file-name">{review.name}</span>
              <span className="review-file-time">Updated {formatTime(review.mtime)}</span>
            </>
          )}
        </div>
        {error && <div className="review-error">{error}</div>}
        {review && review.name === selectedName && (
          <ReviewDecisionContext.Provider value={decisionContext}>
            <article className="markdown-body" ref={articleRef} onClick={onArticleClick}>
              <ReactMarkdown remarkPlugins={[remarkGfm, remarkReview]} components={markdownComponents}>
                {review.content}
              </ReactMarkdown>
            </article>
          </ReviewDecisionContext.Provider>
        )}
      </section>

      {chat && <ReviewChatPanel chat={chat} onClose={() => setChat(null)} />}
    </div>
  );
};

export default ReviewViewer;
