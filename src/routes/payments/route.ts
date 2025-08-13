import { Router } from "express";
import { requireAuthToken } from "../../middleware";
import { createPayment, verifyPayment } from "./controller";

const paymentRouter = Router();

paymentRouter.post("/create", requireAuthToken("STUDENT"), createPayment);
paymentRouter.post("/verify", verifyPayment);

export default paymentRouter;
