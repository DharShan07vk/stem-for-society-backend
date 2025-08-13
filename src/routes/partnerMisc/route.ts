import { Router } from "express";
import { requireAuthToken } from "../../middleware";
import {
  getHomeStatistics,
  getProfileDetails,
  saveAccountDetails,
  savePartnerProfile,
} from "./controller";

const partnerMiscRouter = Router();

partnerMiscRouter.get("/", requireAuthToken("PARTNER"), getHomeStatistics);
partnerMiscRouter.get("/me", requireAuthToken("PARTNER"), getProfileDetails);
partnerMiscRouter.post(
  "/account",
  requireAuthToken("PARTNER"),
  saveAccountDetails,
);
partnerMiscRouter.post(
  "/profile",
  requireAuthToken("PARTNER"),
  savePartnerProfile,
);

export default partnerMiscRouter;
