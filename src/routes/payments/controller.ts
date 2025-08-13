import { and, eq } from "drizzle-orm";
import { Request, RequestHandler, Response } from "express";
import { nanoid } from "nanoid";
import { validateWebhookSignature } from "razorpay/dist/utils/razorpay-utils";
import { z } from "zod";
import { db } from "../../db/connection";
import {
  enquiryTransactionTable,
  trainingEnrolmentTable,
  trainingTable,
  transactionTable,
} from "../../db/schema";
import { razorpay, RZPY_WH_SECRET } from "../../razporpay";
import { INVALID_SESSION_MSG } from "../../utils/constants";
import { createValidationError } from "../../utils/validation";
import { partialRzpyWebhookSchema } from "./validation";

export const createPayment: RequestHandler = async (
  req: Request,
  res: Response,
) => {
  try {
    const studentAuth = req.auth?.["STUDENT"];
    if (!studentAuth) {
      res.status(401).json({
        error: INVALID_SESSION_MSG,
      });
      return;
    }

    /** Validate training ID */
    const trainingId = z
      .object({
        trainingId: z.string().uuid("Invalid training ID"),
      })
      .safeParse(req.body);
    if (!trainingId.success) {
      res.status(400).json(createValidationError(trainingId));
      return;
    }

    /** Check if already enrolled and check if valid training */
    const [[alreadyEnrolled], [training]] = await Promise.all([
      db.query.trainingEnrolmentTable.findMany({
        where: () =>
          and(
            eq(trainingEnrolmentTable.trainingId, trainingId.data.trainingId),
            eq(trainingEnrolmentTable.userId, studentAuth.id),
          ),
        with: {
          transactions: {
            columns: {
              amount: true,
              status: true,
            },
          },
        },
      }),
      db
        .select()
        .from(trainingTable)
        .where(eq(trainingTable.id, trainingId.data.trainingId)),
    ]);
    console.log("🚀 ~ training:", training);
    if (!training) {
      res.status(404).json({
        error: "Could not find the training",
      });
      return;
    }
    if (
      new Date(training.startDate!) < new Date() ||
      new Date(training.endDate!) < new Date()
    ) {
      res.status(400).json({
        error: "Could not enroll because training has already started",
      });
      return;
    }
    // need to check the existing transactions for the enrolment id and see if atleast one success status with the training cost is present already
    if (
      alreadyEnrolled &&
      alreadyEnrolled.transactions.some(
        (d) =>
          Number(d.amount) === Number(training.cost) && d.status === "success",
      )
    ) {
      res.status(400).json({
        error: "Already enrolled in the training",
      });
      return;
    }

    /** Create enrolment if not already created */
    const [enrolment] = await db
      .insert(trainingEnrolmentTable)
      .values({
        trainingId: trainingId.data.trainingId,
        userId: studentAuth.id,
      })
      .onConflictDoUpdate({
        target: [
          trainingEnrolmentTable.userId,
          trainingEnrolmentTable.trainingId,
        ],
        where: and(
          eq(trainingEnrolmentTable.userId, studentAuth.id),
          eq(trainingEnrolmentTable.trainingId, training.id),
        ),
        set: {
          userId: trainingEnrolmentTable.userId,
          trainingId: trainingEnrolmentTable.trainingId,
        },
      })
      .returning();
    console.log("🚀 ~ enrolment:", enrolment);

    const receiptId = nanoid(21);

    /** Init rzpy and create order */
    const order = await razorpay.orders.create({
      amount: Number(training.cost) * 100,
      currency: "INR",
      customer_details: {
        name: studentAuth.firstName + " " + (studentAuth.lastName ?? ""),
        email: studentAuth.email,
        contact: studentAuth.mobile,
        billing_address: {
          country: "India",
        },
        shipping_address: {
          country: "India",
        },
      },
      partial_payment: false,
      notes: {
        reason: `Payment by ${studentAuth.firstName} for training: ${training.title}`,
      },
      receipt: receiptId,
    });

    /** Create new transaction */
    await db.insert(transactionTable).values({
      amount: String(training.cost),
      enrolmentId: enrolment.id,
      status: "pending",
      txnNo: receiptId,
      orderId: order.id,
    });
    res.json({
      data: {
        amount: String(training.cost),
        orderId: order.id,
      },
    });
  } catch (error) {
    console.log("🚀 ~ createPayment ~ error:", error);
    res.status(500).json({
      error: "Server error in creating payment",
    });
  }
};

export const verifyPayment: RequestHandler = async (
  req: Request,
  res: Response,
) => {
  try {
    let errorMessage;

    async function verifyAndProcessPayment(
      data: unknown,
      paymentVerified: boolean,
      rzpyIdempotencyId: string,
    ) {
      const rzpySuccess = partialRzpyWebhookSchema.safeParse(data);

      if (!rzpySuccess.success) {
        console.log("[WH]: failed", "Parsing failed. invalid schema");
        console.dir(rzpySuccess.error, { depth: 5 });
        return;
      }

      const rzpyOrderId = rzpySuccess.data.payload.payment.entity.order_id;

      // fetch rzpy order details
      const rzpyOrder = await razorpay.orders.fetch(rzpyOrderId);

      // obtain reference no
      const referenceId = rzpyOrder.receipt;
      if (!referenceId) {
        console.log(
          "[WH]: failed",
          "Invalid reference Id. Cannot fetch system's reference ID",
        );
        console.dir(rzpyOrder, { depth: 5 });
        return;
      }

      if (!paymentVerified) {
        const data = rzpySuccess.data;

        errorMessage = "Payment verification failed. Invalid WH from server";
        console.log("[WH]: error", errorMessage);

        if (referenceId.includes("INST_")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else if (referenceId.includes("PSYC")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else if (referenceId.includes("CAREER_")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else {
          // normal tran process
          await db
            .update(transactionTable)
            .set({
              status: "failed",
              paymentId: data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(transactionTable.orderId, rzpyOrderId),
                eq(transactionTable.txnNo, referenceId),
              ),
            );
        }
        return;
      }

      const transactionAlready = await db.query.transactionTable.findFirst({
        where(fields, ops) {
          return ops.eq(fields.idempotencyId, rzpyIdempotencyId);
        },
      });

      if (transactionAlready?.id) {
        errorMessage = "WH already received";
        console.log("[WH]: already:", errorMessage);
        return;
      }

      if (rzpySuccess.data.payload.payment.entity.status === "failed") {
        errorMessage = `Payment failed: ${rzpySuccess.data.payload.payment.entity.error_description} - ${rzpySuccess.data.payload.payment.entity.error_description}`;

        if (referenceId.includes("INST_")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: rzpySuccess.data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else if (referenceId.includes("PSYC")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: rzpySuccess.data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else if (referenceId.includes("CAREER_")) {
          await db
            .update(enquiryTransactionTable)
            .set({
              status: "failed",
              paymentId: rzpySuccess.data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(enquiryTransactionTable.txnNo, referenceId),
                eq(enquiryTransactionTable.orderId, rzpyOrderId),
              ),
            );
        } else {
          // normal tran process
          await db
            .update(transactionTable)
            .set({
              status: "failed",
              paymentId: rzpySuccess.data.payload.payment.entity.id,
              idempotencyId: rzpyIdempotencyId,
            })
            .where(
              and(
                eq(transactionTable.orderId, rzpyOrderId),
                eq(transactionTable.txnNo, referenceId),
              ),
            );
        }
        errorMessage = "Payment failed. Invalid WH schema";
        console.log("[WH]: error", errorMessage);
        return;
      }

      if (referenceId.includes("INST_")) {
        await db
          .update(enquiryTransactionTable)
          .set({
            status: "success",
            paymentId: rzpySuccess.data.payload.payment.entity.id,
            idempotencyId: rzpyIdempotencyId,
          })
          .where(
            and(
              eq(enquiryTransactionTable.txnNo, referenceId),
              eq(enquiryTransactionTable.orderId, rzpyOrderId),
            ),
          );
      } else if (referenceId.includes("PSYC")) {
        await db
          .update(enquiryTransactionTable)
          .set({
            status: "success",
            paymentId: rzpySuccess.data.payload.payment.entity.id,
            idempotencyId: rzpyIdempotencyId,
          })
          .where(
            and(
              eq(enquiryTransactionTable.txnNo, referenceId),
              eq(enquiryTransactionTable.orderId, rzpyOrderId),
            ),
          );
      } else if (referenceId.includes("CAREER_")) {
        await db
          .update(enquiryTransactionTable)
          .set({
            status: "success",
            paymentId: rzpySuccess.data.payload.payment.entity.id,
            idempotencyId: rzpyIdempotencyId,
          })
          .where(
            and(
              eq(enquiryTransactionTable.txnNo, referenceId),
              eq(enquiryTransactionTable.orderId, rzpyOrderId),
            ),
          );
      } else {
        // normal tran process
        await db.transaction(async (tx) => {
          const [transaction] = await tx
            .update(transactionTable)
            .set({
              status: "success",
              paymentId: rzpySuccess.data.payload.payment.entity.id,
            })
            .where(
              and(
                eq(transactionTable.orderId, rzpyOrderId),
                eq(transactionTable.txnNo, referenceId),
              ),
            )
            .returning();

          if (!transaction || !transaction.enrolmentId) {
            tx.rollback();
            return;
          }
          await tx
            .update(trainingEnrolmentTable)
            .set({
              paidOn: new Date(),
            })
            .where(eq(trainingEnrolmentTable.id, transaction.enrolmentId));
        });
      }
      return;
    }

    const rzpyIdempotency = req.headers["x-razorpay-event-id"];
    const rzpyWHSignature = req.headers["x-razorpay-signature"];
    console.log(`Payload for Event ID: ${rzpyIdempotency}`);
    console.log(`Signature for Event ID: ${rzpyWHSignature}`);

    const rawData = req.body;
    console.log("[WH]: data:");
    console.dir(rawData, { depth: 6 });

    if (!rzpyWHSignature || !rzpyIdempotency) {
      errorMessage = "Invalid request - No signature found";
      console.log("[WH]: errorMessage:", errorMessage);
      res.status(400).json({ error: "Invalid request" });
      return;
    }

    const webhookVerified = validateWebhookSignature(
      JSON.stringify(rawData),
      String(rzpyWHSignature),
      RZPY_WH_SECRET!,
    );

    if (!webhookVerified) {
      errorMessage = "Invalid webhook. Could not be verified!";
      console.log("[WH]: errorMessage:", errorMessage);
      res.status(400).json({ error: errorMessage });
      return;
    }

    // @ts-expect-error llosu
    verifyAndProcessPayment(rawData, webhookVerified, rzpyIdempotency);

    res.json({ success: true });
  } catch (error) {
    console.log("🚀 ~ verifyPayment ~ error:", error);
    res.status(500).json({
      error: "Server error in verifying payment",
    });
  }
};
