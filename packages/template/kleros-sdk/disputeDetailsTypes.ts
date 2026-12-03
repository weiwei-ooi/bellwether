// Copied verbatim (imports adjusted) from kleros/kleros-v2 kleros-sdk/src/dataMappings/utils/disputeDetailsTypes.ts
// at commit 040e0c0e02733d284df119a6e42a42fd796bab31. MIT License, Copyright (c) 2021 Kleros. See docs/CREDITS.md.
import { z } from "zod";
import DisputeDetailsSchema, { AliasSchema, AnswerSchema, AttachmentSchema } from "./disputeDetailsSchema.js";

export { QuestionType, RefuseToArbitrateAnswer } from "./disputeDetailsSchema.js";
export type DisputeDetails = z.infer<typeof DisputeDetailsSchema>;
export type Answer = z.infer<typeof AnswerSchema>;
export type Alias = z.infer<typeof AliasSchema>;
export type Attachment = z.infer<typeof AttachmentSchema>;
