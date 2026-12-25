import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkReview from '../remarkReview';
import { describeMoment } from './workTexts';
import '../reviewLabels.css';
import './ReviewReportPart.css';

const plugins = [remarkGfm, remarkReview];
const ExternalLink = ({ node, href, children, ...props }) => <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
// The ids of the headings belong to the Review Viewer, where they are unique
const heading = Tag => ({ node, id, ...props }) => <Tag {...props} />;
const components = { a: ExternalLink, h2: heading('h3'), h3: heading('h4'), h4: heading('h5'), h5: heading('h6') };
// The summary sits in a button, where a link cannot be
const inlineComponents = { p: ({ children }) => <>{children}</>, a: ({ children }) => <>{children}</> };

/** Text of a review report, with its labels as colored badges. HTML in it is shown as text. */
export const ReportMarkdown = ({ text, isInline = false }) => (
  <ReactMarkdown remarkPlugins={plugins} components={isInline ? inlineComponents : components}>{text}</ReactMarkdown>
);

/**
 * One line that opens below it, for a review report or Claude's review of one PR. "children" is what it opens,
 * or nothing when the line says everything.
 */
export const ReviewLine = ({ label, summary, title, link, children }) => {
  const [isOpen, setIsOpen] = useState(false);
  const bodyId = useId();
  const text = <><span className="report-part-label">{label}</span> {summary}</>;
  return (
    <div className="report-part">
      <div className="report-part-head">
        {children ? (
          <button
            type="button"
            className="report-part-toggle"
            data-item=""
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            title={title}
            onClick={() => setIsOpen(!isOpen)}
          >
            {text}
          </button>
        ) : <span className="report-part-toggle report-part-plain" title={title}>{text}</span>}
        {link}
      </div>
      {isOpen && <div id={bodyId} className="report-part-body">{children}</div>}
    </div>
  );
};

/**
 * The part of the newest review report about one PR: its "This round" summary, and the whole part when opened, with
 * the important changes of the report that are about this PR. The link opens the whole report at this PR, where the
 * decisions are written.
 */
const ReviewReportPart = ({ report, pullRequestId }) => {
  const hasBody = Boolean(report.markdown || report.changes.length);
  const link = (
    <Link
      className="report-part-link"
      to={`/reviews?file=${encodeURIComponent(report.file)}&pr=${pullRequestId}`}
      title={`Open ${report.file} at this PR, with the boxes for your decisions`}
    >
      In the report
    </Link>
  );
  return (
    <ReviewLine
      label={`Review report, ${describeMoment(report.at)}:`}
      summary={report.summary ? <ReportMarkdown text={report.summary} isInline /> : 'see the report'}
      title={hasBody ? 'Show what the report says about this PR' : undefined}
      link={link}
    >
      {hasBody && (
        <>
          {report.changes.map(change => (
            <section key={change.title} className="report-part-change">
              <h3>{change.title}</h3>
              <ReportMarkdown text={change.markdown} />
            </section>
          ))}
          {report.markdown && <ReportMarkdown text={report.markdown} />}
        </>
      )}
    </ReviewLine>
  );
};

export default ReviewReportPart;
