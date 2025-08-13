import { Router } from "express";
import { registerUser, signIn } from "./controller";

const partnerAuthRouter = Router();

partnerAuthRouter.post("/register", registerUser);
partnerAuthRouter.post("/sign-in", signIn);

export default partnerAuthRouter;
