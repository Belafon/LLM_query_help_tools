import React, { useId, useState } from 'react';
import { SENDS_TEXT } from '../shortcuts/shortcutTexts';
import { isPlainEnter } from './keys';
import RefuseForm from './RefuseForm';

const NO_ANSWER = { labels: [], hasOwnText: false, ownText: '' };

/** Claude gets one text per question: "Red", or "Red, Blue, my own words" when several answers are possible. */
const toAnswerText = ({ labels, hasOwnText, ownText }) => (
  [...labels, hasOwnText && ownText.trim()].filter(Boolean).join(', ')
);

const Choice = ({ type, name, isChosen, onChoose, title, explanation }) => (
  <label className="chat-choice">
    <input type={type} name={name} checked={isChosen} onChange={onChoose} />
    <span>
      {title}
      {explanation && <span className="work-small">{explanation}</span>}
    </span>
  </label>
);

const Question = ({ question: { question, options = [], multiSelect }, answer, onChange, onEnter }) => {
  const name = useId();
  const type = multiSelect ? 'checkbox' : 'radio';

  const choose = label => {
    if (!multiSelect) return onChange({ ...answer, labels: [label], hasOwnText: false });
    const labels = answer.labels.includes(label)
      ? answer.labels.filter(chosen => chosen !== label)
      : options.map(option => option.label).filter(known => known === label || answer.labels.includes(known));
    return onChange({ ...answer, labels });
  };
  const setHasOwnText = hasOwnText => onChange({ ...answer, hasOwnText, labels: multiSelect ? answer.labels : [] });

  return (
    <fieldset className="chat-question">
      <legend>{question}</legend>
      {multiSelect && <p className="work-small">You can choose several answers.</p>}
      {options.map(({ label, description }) => (
        <Choice
          key={label}
          type={type}
          name={name}
          isChosen={answer.labels.includes(label)}
          onChoose={() => choose(label)}
          title={label}
          explanation={description}
        />
      ))}
      <Choice
        type={type}
        name={name}
        isChosen={answer.hasOwnText}
        onChoose={() => setHasOwnText(!multiSelect || !answer.hasOwnText)}
        title="My own answer"
      />
      {answer.hasOwnText && (
        <textarea
          className="chat-own-answer"
          rows={2}
          aria-label={`My own answer to: ${question}`}
          value={answer.ownText}
          onChange={event => onChange({ ...answer, ownText: event.target.value })}
          onKeyDown={event => {
            if (isPlainEnter(event)) onEnter(event);
          }}
        />
      )}
    </fieldset>
  );
};

/** The questions that Claude asks by itself, one or several at once. */
const QuestionRequest = ({ request: { questions = [] }, onAnswer }) => {
  const [answers, setAnswers] = useState(() => questions.map(() => NO_ANSWER));
  const [isRefusing, setIsRefusing] = useState(false);
  const texts = answers.map(toAnswerText);
  const missing = texts.filter(text => !text).length;

  const send = event => {
    event.preventDefault();
    if (missing) return;
    onAnswer({
      decision: 'allow',
      answers: Object.fromEntries(questions.map(({ question }, index) => [question, texts[index]])),
    });
  };

  return (
    <>
      <div className="chat-request-content">
        <h3>{questions.length === 1 ? 'Claude has a question for you' : `Claude has ${questions.length} questions for you`}</h3>
        {questions.map((question, index) => (
          <Question
            key={index}
            question={question}
            answer={answers[index]}
            onChange={answer => setAnswers(current => current.with(index, answer))}
            onEnter={send}
          />
        ))}
      </div>
      {isRefusing ? (
        <RefuseForm
          label="What should Claude do instead? You can leave this empty."
          sendText="Continue without an answer"
          onSend={message => onAnswer({ decision: 'deny', message: message || 'The user does not want to answer this question.' })}
          onBack={() => setIsRefusing(false)}
        />
      ) : (
        <div className="chat-buttons">
          <button type="button" className="work-button chat-main-button" aria-disabled={missing > 0} onClick={send} {...SENDS_TEXT}>
            {questions.length === 1 ? 'Send this answer' : 'Send these answers'}
          </button>
          <button type="button" className="work-button" onClick={() => setIsRefusing(true)}>Do not answer…</button>
          {missing > 0 && questions.length > 1 && (
            <span className="work-small">{missing} of {questions.length} questions still without an answer</span>
          )}
        </div>
      )}
    </>
  );
};

export default QuestionRequest;
