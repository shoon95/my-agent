export type AutoReviewFailureCode =
  | "credits_required"
  | "connection_unavailable"
  | "model_unavailable"
  | "decision_auth"
  | "provider_construction"
  | "decrypt"
  | "unexpected";

/** What a card and its audit show for a reviewer that could not run. */
export const AUTO_REVIEW_FAILURE_REASONS: Record<AutoReviewFailureCode, string> = {
  credits_required: "Checker needs model credits.",
  connection_unavailable: "Checker connection is unavailable.",
  model_unavailable: "Checker model is unavailable.",
  decision_auth: "Checker could not authenticate.",
  provider_construction: "Checker is not set up.",
  decrypt: "Checker connection could not be read.",
  unexpected: "Checker could not complete the review.",
};

export const TOO_LONG_TO_REVIEW = "Too long to review.";
