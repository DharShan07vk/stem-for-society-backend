import { z } from "zod";

export const accountSchema = z.union([
  z.object({
    bank_account: z.object({
      ifsc: z.string().min(1),
      bank_name: z.string().min(1),
      name: z.string().min(1),
      account_number: z.string().min(1),
    }),
  }),
  z.object({
    vpa: z.object({
      address: z.string().min(1),
    }),
  }),
]);

export const partnerProfileSchema = z.object({
  email: z.string().email("Invalid email address"),
  firstName: z.string().refine((value) => /^[a-zA-Z\s]{2,100}$/g.test(value), {
    message:
      "Contact name should not contain special characters and must be within 100 letters",
  }),
  lastName: z
    .string()
    .refine((value) => /^[a-zA-Z\s]{2,100}$/g.test(value), {
      message:
        "Contact name should not contain special characters and must be within 100 letters",
    })
    .nullish()
    .or(z.literal("")),
  phone: z.string().refine((value) => /^[6-9]\d{9}$/.test(value), {
    message: "Phone number must be 10 digits and start with 6, 7, 8, or 9",
  }),
  city: z
    .string()
    .min(2, "Invalid city")
    .max(100, "Maximum city name limit reached"),
  state: z
    .string()
    .min(2, "Invalid state")
    .max(100, "Maximum state name limit reached"),
  pincode: z.string().regex(/[0-9]{6}/g, "Invalid pincode"),
});
