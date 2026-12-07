import type { TextPart, UserMessage } from "@opencode-ai/sdk"

// The SDK's UserMessage also requires agent and model, which an
// injected note has no source for; the OpenCode 2 codec reads only
// these four fields, so the return type names exactly those.
type TransformUserMessage = {
  info: Pick<UserMessage, "id" | "sessionID" | "role" | "time">
  parts: TextPart[]
}

// A message that a transform hook adds to the V1 output must be a
// complete V1 message: the OpenCode 2 write-back keys messages by id
// and reads info.time, so a message without them fails the request.
export function createTransformUserMessage(input: {
  sessionID: string
  id: string
  text: string
}): TransformUserMessage {
  const { sessionID, id, text } = input
  return {
    info: { id, sessionID, role: "user", time: { created: Date.now() } },
    parts: [{ id: `${id}_text`, sessionID, messageID: id, type: "text", text, synthetic: true }],
  }
}
