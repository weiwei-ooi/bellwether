// Copied verbatim (imports adjusted) from kleros/kleros-v2 kleros-sdk/src/dataMappings/utils/populateTemplate.ts
// at commit 040e0c0e02733d284df119a6e42a42fd796bab31. MIT License, Copyright (c) 2021 Kleros. See docs/CREDITS.md.
import mustache from "mustache";
import { DisputeDetails } from "./disputeDetailsTypes.js";
import DisputeDetailsSchema, { RefuseToArbitrateAnswer } from "./disputeDetailsSchema.js";
import { lambdas } from "./lambdas.js";

export const populateTemplate = (mustacheTemplate: string, data: Record<string, unknown>): DisputeDetails => {
  const render = mustache.render(mustacheTemplate, { ...lambdas, ...data });
  const dispute = JSON.parse(render);

  const validation = DisputeDetailsSchema.safeParse(dispute);
  if (!validation.success) {
    throw validation.error;
  }

  return findAndUpdateRTA(dispute);
};

// Filter out any existing answer with id 0 and add customised Refuse to Arbitrate option
const findAndUpdateRTA = (dispute: DisputeDetails) => {
  const templateRTAIndex = (dispute as DisputeDetails).answers.findIndex(
    (answer) => answer.id && BigInt(answer.id) === BigInt(0)
  );

  if (templateRTAIndex !== -1) {
    dispute.answers[templateRTAIndex] = {
      ...RefuseToArbitrateAnswer,
      description: dispute.answers[templateRTAIndex].description ?? RefuseToArbitrateAnswer.description,
    };
  } else {
    dispute.answers = [RefuseToArbitrateAnswer, ...dispute.answers];
  }

  return dispute;
};
