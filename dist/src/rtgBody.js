"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildRtgA2aBody = buildRtgA2aBody;
function buildRtgA2aBody(request, pluginVersion) {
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
