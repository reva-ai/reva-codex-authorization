import { CedarRequest } from './types';

// The body this plugin sends to RTG: the rtg/a2a payload, the same structure the
// other Reva plugins use. The Reva fields (action, resource, subject, principal,
// context, transmission, session, threadId) sit under "rtg/a2a" and the prompt
// sits at the root under its promptKey.
//
// The principal is ALSO sent at the top level. The gateway's user-scope check
// (X-Reva-Verification-Codes: CODE_USER_SCOPE, which this plugin always asks for)
// compares the top-level principal.id with the user the API key is tied to, and
// it does not read inside "rtg/a2a". RTG reads the nested one, so both are the
// same user.
//
// pluginVersion is optional: this plugin does not send one today, so it is
// omitted from the wire unless a caller passes it.
//
// The rest of the plugin keeps building the flat CedarRequest; only the wire body
// is reshaped here.
export interface RtgA2aBody {
  userQuery: string;
  principal: CedarRequest['principal'];
  pluginVersion?: string;
  'rtg/a2a': {
    action: CedarRequest['action'];
    resource: CedarRequest['resource'];
    subject: CedarRequest['subject'];
    principal: CedarRequest['principal'];
    context: CedarRequest['context'];
    transmission: CedarRequest['transmission'];
    session: CedarRequest['session'];
    // Reva stamps the decision log's thread from threadId; session.id stays for
    // callers that still read it.
    threadId: string;
  };
}

export function buildRtgA2aBody(request: CedarRequest, pluginVersion?: string): RtgA2aBody {
  return {
    userQuery: request.transmission.userQuery,
    principal: request.principal,
    pluginVersion,
    'rtg/a2a': {
      action: request.action,
      resource: request.resource,
      subject: request.subject,
      principal: request.principal,
      context: request.context,
      transmission: request.transmission,
      session: request.session,
      threadId: request.session.id,
    },
  };
}
