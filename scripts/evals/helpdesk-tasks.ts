/**
 * The 40 synthetic helpdesk tasks in the difficulty eval set (v1.1, slice D0).
 *
 * Four topics, five easy and five hard tasks in each: design note 10 measured that
 * embeddings group requests by topic first, so a kNN index only separates easy
 * from hard if every topic has both. Easy means one lookup or one operation;
 * hard means several steps, usually with a rule that's easy to miss.
 *
 * Every task carries the policy it needs, so the right answer never depends on
 * what a model happens to know. Each answer is computed from an expression that
 * follows the question, never typed, so a slip in the arithmetic can't become a
 * wrong label. Every company, plan and price is made up.
 */

export type Topic = "billing" | "plans" | "refunds" | "shipping";
export type Level = "easy" | "hard";

export interface HelpdeskTask {
  id: string;
  topic: Topic;
  level: Level;
  text: string;
  /** The exact answer: a number, compared to two decimal places. */
  answer: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
/** A delivery fee that's waived at or above a threshold. */
const feeUnless = (amount: number, freeFrom: number, fee: number) => (amount >= freeFrom ? 0 : fee);
/** Refund bands by day since purchase (day 1 is the purchase date): full to day 14, half to day 30, then nothing. */
const refundBand = (day: number, price: number) => (day <= 14 ? price : day <= 30 ? price * 0.5 : 0);
const task = (topic: Topic, level: Level, n: number, text: string, answer: number): HelpdeskTask => ({
  id: `h-${topic}-${level === "easy" ? "e" : "h"}${n}`,
  topic,
  level,
  text,
  answer: round2(answer),
});

export const helpdeskTasks: readonly HelpdeskTask[] = [
  // ---- Billing ----
  task("billing", "easy", 1, "The Pro plan costs ₹999 a month. How much do 3 months cost?", 3 * 999),
  task("billing", "easy", 2, "An invoice has a subtotal of ₹2,400 and GST at 18%. How much is the GST?", 2400 * 0.18),
  task("billing", "easy", 3, "An invoice has three lines: ₹1,250, ₹830 and ₹400. What is the invoice total?", 1250 + 830 + 400),
  task("billing", "easy", 4, "The late fee is a flat ₹150 per overdue invoice. A customer has 2 overdue invoices. What is the total late fee?", 2 * 150),
  task("billing", "easy", 5, "The Team plan costs ₹349 per user per month. What does one month cost for 6 users?", 6 * 349),
  task(
    "billing",
    "hard",
    1,
    "The plan costs ₹1,330 a month, so ₹3,990 for the quarter, but the customer's three monthly invoices are ₹1,330, ₹1,330 and ₹1,520, which total ₹4,180. By how many rupees is the wrong invoice too high?",
    1520 - 1330,
  ),
  task(
    "billing",
    "hard",
    2,
    "An invoice subtotal is ₹5,000. The customer has a 10% loyalty discount, applied before GST. GST is 18% of the discounted amount. A ₹200 credit note is then taken off the total. How much does the customer pay?",
    5000 * 0.9 * 1.18 - 200,
  ),
  task(
    "billing",
    "hard",
    3,
    "The Team plan costs ₹349 per user per month. A team of 8 was billed on the 1st of a 30-day month. On the 16th they add 4 users, charged pro rata for the days left in the month, counting the 16th. What is the extra charge in rupees?",
    (4 * 349 * (30 - 16 + 1)) / 30,
  ),
  task("billing", "hard", 4, "An invoice shows ₹11,800, which includes GST at 18%. What was the amount before GST?", 11800 / 1.18),
  task(
    "billing",
    "hard",
    5,
    "A customer was charged ₹999 twice for the same month, and a ₹150 late fee was charged by mistake. Both mistakes are refunded by taking them off next month's ₹999 bill, and anything left over goes back to their card. How many rupees go back to the card?",
    999 + 150 - 999,
  ),

  // ---- Plans ----
  task("plans", "easy", 1, "The monthly plan costs ₹999. How much does a year on the monthly plan cost?", 12 * 999),
  task("plans", "easy", 2, "The Basic plan includes 5 projects and the Pro plan includes 25. How many more projects does Pro include?", 25 - 5),
  task("plans", "easy", 3, "Extra storage is sold in 50 GB packs. A customer needs 200 GB more. How many packs do they need?", 200 / 50),
  task("plans", "easy", 4, "Each seat on the Team plan includes 2 GB of storage. How many GB does a team of 12 seats get?", 12 * 2),
  task("plans", "easy", 5, "A coupon gives 20% off the ₹1,500 monthly plan. What is the monthly price with the coupon?", 1500 * 0.8),
  task(
    "plans",
    "hard",
    1,
    "The annual plan costs 12% less than paying ₹1,000 a month for 12 months. A customer who has paid for exactly 5 months switches to the annual plan, and what they've already paid is taken off its price. How much do they pay at the switch?",
    12 * 1000 * 0.88 - 5 * 1000,
  ),
  task(
    "plans",
    "hard",
    2,
    "A customer upgrades from Basic (₹600 a month) to Pro (₹1,500 a month) on day 11 of a 30-day billing month. An upgrade charges the price difference for the days left, counting day 11. How much is charged at the upgrade?",
    ((1500 - 600) * (30 - 11 + 1)) / 30,
  ),
  task(
    "plans",
    "hard",
    3,
    "Extra storage comes in 50 GB packs at ₹120 each, or as a 500 GB bundle for ₹1,000. A customer needs 430 GB. What is the cheapest way to cover it, in rupees?",
    Math.min(Math.ceil(430 / 50) * 120, 1000),
  ),
  task(
    "plans",
    "hard",
    4,
    "The Team plan costs ₹349 per user per month, and the first 3 users are free. Annual billing gives 2 months free, so a year costs 10 months. What does a team of 10 users pay for a year on annual billing?",
    (10 - 3) * 349 * 10,
  ),
  task(
    "plans",
    "hard",
    5,
    "A customer pays for 3 seats at ₹349 each and 2 storage packs at ₹120 each per month. Next month they remove 1 seat and add 3 packs, and get 15% off the new monthly total. What is the new monthly bill, rounded to the nearest rupee?",
    Math.round(((3 - 1) * 349 + (2 + 3) * 120) * 0.85),
  ),

  // ---- Refunds ----
  task("refunds", "easy", 1, "The refund window is 14 days from purchase. A customer asks 9 days after buying. How many days are left in the window?", 14 - 9),
  task("refunds", "easy", 2, "Refunds take 5 to 7 working days to reach the card. What is the longest a customer may wait, in working days?", 7),
  task("refunds", "easy", 3, "A customer returns 2 of the 5 mugs they bought at ₹350 each. How much is refunded?", 2 * 350),
  task("refunds", "easy", 4, "The restocking fee is 10% of the item's price. The item costs ₹2,000. How much is the fee?", 2000 * 0.1),
  task("refunds", "easy", 5, "A course costs ₹1,800, and cancelling before it starts gets a full refund. A customer cancels before it starts. How much is refunded?", 1800),
  task(
    "refunds",
    "hard",
    1,
    "Refund policy: a full refund up to day 14 after purchase, 50% from day 15 to day 30, nothing after that. The purchase date is day 1. A customer bought a ₹4,000 plan on 3 March and asks for a refund on 20 March. How much is refunded?",
    refundBand(20 - 3 + 1, 4000),
  ),
  task(
    "refunds",
    "hard",
    2,
    "A ₹12,000 annual plan is refunded for its unused whole months, minus a ₹500 cancellation fee. A month that has started counts as used. The customer cancels 4 months and 10 days into the year. How much is refunded?",
    (12 - 5) * (12000 / 12) - 500,
  ),
  task(
    "refunds",
    "hard",
    3,
    "A customer bought three items for ₹1,200, ₹800 and ₹500, with 10% off the whole order. They return the ₹800 item. A refund gives back what was actually paid for the item. How much is refunded?",
    800 * 0.9,
  ),
  task(
    "refunds",
    "hard",
    4,
    "A ₹2,500 order was paid with ₹500 from a gift card and the rest by card. Refunds go back to the gift card first, up to what was paid with it, then to the card. The customer returns items worth ₹1,700. How much goes back to the card?",
    1700 - Math.min(1700, 500),
  ),
  task(
    "refunds",
    "hard",
    5,
    "A subscription costs ₹600 a month and is charged on the 1st. The customer asked to cancel on 20 January but was still charged on 1 February and 1 March. Every charge after a cancellation request is refunded, the 1 January charge is kept, and each refund has a ₹25 processing fee. How much is refunded in total?",
    2 * 600 - 2 * 25,
  ),

  // ---- Shipping ----
  task("shipping", "easy", 1, "Standard delivery costs ₹60, and orders of ₹999 or more ship free. A cart comes to ₹1,240. What is the delivery charge in rupees?", feeUnless(1240, 999, 60)),
  task("shipping", "easy", 2, "Express delivery costs ₹150 per parcel. An order ships in 3 parcels. What is the express charge?", 3 * 150),
  task("shipping", "easy", 3, "Shipping costs ₹40 per kg. A parcel weighs 2.5 kg. What does it cost to ship?", 2.5 * 40),
  task("shipping", "easy", 4, "Cash on delivery adds ₹30 to an order. An order comes to ₹720. What is the total with cash on delivery?", 720 + 30),
  task("shipping", "easy", 5, "Each box holds 6 jars. How many boxes are needed for 30 jars?", 30 / 6),
  task(
    "shipping",
    "hard",
    1,
    "Shipping costs ₹40 per kg, with each parcel's weight rounded up to the next whole kg, and orders over ₹2,000 get 50% off shipping. An order of ₹2,350 ships as two parcels of 1.2 kg and 3.6 kg. What is the shipping charge?",
    (Math.ceil(1.2) + Math.ceil(3.6)) * 40 * 0.5,
  ),
  task(
    "shipping",
    "hard",
    2,
    "Each box holds 6 jars and is charged as 3.5 kg, full or not. Shipping costs ₹55 per box plus ₹10 per kg. What does it cost to ship 40 jars?",
    Math.ceil(40 / 6) * (55 + 3.5 * 10),
  ),
  task(
    "shipping",
    "hard",
    3,
    "Two of an order's three parcels went to the customer's old address. Redelivery is free when the address mistake is ours and ₹80 per parcel when it's the customer's. One parcel went there because the customer changed the address after dispatch, the other because our system used an out-of-date address. The third parcel arrived damaged and is replaced free. How much does the customer pay in total?",
    1 * 80 + 1 * 0 + 0,
  ),
  task(
    "shipping",
    "hard",
    4,
    "Delivery is free for orders of ₹999 or more after discounts; otherwise it costs ₹60. A cart comes to ₹1,150 and has a 15% coupon. What does the customer pay in total, including delivery?",
    1150 * 0.85 + feeUnless(1150 * 0.85, 999, 60),
  ),
  task(
    "shipping",
    "hard",
    5,
    "A customer orders 14 kg of goods. A parcel can weigh at most 5 kg, and the goods are packed into as few parcels as possible. Each parcel costs ₹70 plus ₹12 per kg. What does shipping cost?",
    Math.ceil(14 / 5) * 70 + 14 * 12,
  ),
];
