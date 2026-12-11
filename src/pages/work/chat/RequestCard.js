import React from 'react';
import { countOf } from '../workTexts';
import PermissionRequest from './PermissionRequest';
import PlanRequest from './PlanRequest';
import QuestionRequest from './QuestionRequest';

const FORMS = { permission: PermissionRequest, question: QuestionRequest, plan: PlanRequest };

/** What Claude asks right now. Several requests are shown one after the other. */
const RequestCard = ({ requests, isConnected, onAnswer, ref }) => {
  const [request] = requests;
  const Form = FORMS[request.kind] || PermissionRequest;
  const more = requests.length - 1;

  return (
    <section className="chat-request" aria-label="Claude asks you" ref={ref} tabIndex={-1} data-part="question">
      {more > 0 && <p className="work-small">{countOf(more, 'more request comes', 'more requests come')} after this one.</p>}
      {/* "inert" keeps the typed text while an answer cannot be given */}
      <div className="chat-request-form" inert={request.isAnswered || !isConnected}>
        <Form key={request.requestId} request={request} onAnswer={answer => onAnswer(request.requestId, answer)} />
      </div>
      {request.isAnswered && <p className="work-small">Sending your answer…</p>}
    </section>
  );
};

export default RequestCard;
