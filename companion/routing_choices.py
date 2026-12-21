"""Finite-choice routing: the model chooses; MLX masks invalid output tokens."""
from agent_protocol import ProtocolError, RouteDecision

ROUTE_CODES = {
    '0': dict(action='answer'),
    '1': dict(action='current'),
    '2': dict(action='current', detail='text'),
    '3': dict(action='history'),
    '4': dict(action='compare'),
}

ROUTING_POLICY = '''Select context for a private local assistant. Output ONE digit, nothing else:
0 = ordinary conversation, general knowledge, or rephrasing/translating your previous answer; no visual lookup.
1 = inspect a fresh camera image for what is visible now.
2 = inspect a fresh higher-detail camera image to read text, logos or labels, or count objects.
3 = retrieve past visual observations to answer a historical question.
4 = compare past observations with the current camera image to assess a change or movement.
"How many chairs are in the room?", "Count the chairs", and "How many can you see?" need 2.
"Can you see any chairs?", "Do you see a phone?", "Is there a phone in the room?" need 1.
Repeated current-visibility questions still need a NEW image, not an answer copied from dialogue.
A previous negative answer must not switch a visual follow-up to route 0. A live camera tool may be available even when no image is
included in this routing prompt. Request it; earlier assistant claims about no camera are not authoritative.
Lost-object questions need memory, even if phrased in the present tense:
"Can you help me find my phone?", "Where is my phone?", "Have you seen my phone?" need 3 first.
Answer from recorded observations when they support a last-known location. Request a fresh view when the question requires current evidence or history is insufficient.
"When did you last see my phone?" needs 3. "Can you see the phone right now?" needs 1.
Do not substitute a current-image-only search for a last-known-location search.
Resolve "it", "that" and follow-up questions using the recent dialogue.
"What was he doing before that?" and "What was he doing before he placed it?" need 3.
These ask for new historical evidence, not rephrasing. Retrieve the preceding action sequence.
"Did someone move my yellow Google pillow?" needs 4. A current snapshot alone cannot establish movement or no movement.
"Was it moved previously?" following the pillow question needs 3, searching past locations of the yellow Google pillow.
"It should say Google on it" needs 2. "Do you see anything in the room that says Google?" needs 2.
"What does Google do as a company?" needs 0. "Make that one sentence" needs 0.
"When was it there?", "Since when?", and "What time did you see it?" after discussing an object need 3.
Retrieve dated observations rather than answering from dialogue or inspecting only the current view.
Earlier assistant claims can be wrong: they are not proof of what happened.
Do not answer the question or write JSON. Choose only 0, 1, 2, 3 or 4.
'''

HISTORY_QUERY_POLICY = '''Write ONLY a short self-contained English visual-history search query.
Resolve pronouns from the recent dialogue. Preserve the named object and any time reference.
For "when was it there", include the object, referenced surface/location and "when first observed".
Do not drop timing words such as when, first, last or since. Do not invent a time range.
For a question about movement, search the object's earlier locations, not only the word "moved".
Do not answer the user, produce JSON, or claim evidence. Return just the query, at most 50 words.
'''


def decision_for_code(text):
    code=text.strip()
    if code not in ROUTE_CODES:
        raise ProtocolError('Constrained routing returned no valid choice')
    return RouteDecision(**ROUTE_CODES[code])


class ChoiceConstraint:
    def __init__(self, processor, mx):
        tokenizer=getattr(processor,'tokenizer',processor)
        self.mx=mx
        self.ids=[]
        for code in ROUTE_CODES:
            ids=tokenizer.encode(code,add_special_tokens=False)
            if len(ids)!=1 or tokenizer.decode(ids)!=code:
                raise RuntimeError('The loaded tokenizer cannot encode routing choices as single tokens')
            self.ids.append(ids[0])
        if len(set(self.ids))!=len(ROUTE_CODES):
            raise RuntimeError('Routing choices have overlapping token IDs')

    def __call__(self, tokens, logits):
        # Operates on native MLX arrays; no token-by-token CPU copy or sync.
        vocabulary=self.mx.arange(logits.shape[-1])
        allowed=vocabulary==self.ids[0]
        for token in self.ids[1:]:
            allowed=allowed | (vocabulary==token)
        return self.mx.where(allowed,logits,float('-inf'))


def temporal_followup(prompt):
    """Narrow retrieval safeguard, not a replacement for general model routing."""
    import re
    return bool(re.search(r"\b(before that|after that|before (?:he|she|they|you|i)|what (?:was|were|had).*(?:doing|done)|what happened (?:before|earlier))\b",prompt,re.I))
