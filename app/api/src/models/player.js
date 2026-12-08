import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// One person at a table during one visit. Identified by the phone's device cookie, no login.
const playerSchema = new mongoose.Schema(
  {
    restaurantId: { type: ObjectId, ref: 'Restaurant', required: true },
    sessionId: { type: ObjectId, ref: 'TableSession', required: true },
    deviceId: { type: String, required: true },
    name: { type: String, required: true },
    avatar: { type: String, required: true },
    notifyConsent: { type: Boolean, default: false }, // wants a WhatsApp copy of the bill
    phone: String, // only with consent; deleted when the table closes
    paidAt: Date, // "I've paid", shown to the table
  },
  { timestamps: true, versionKey: false }
);

playerSchema.index({ sessionId: 1, deviceId: 1 }, { unique: true }); // one player per phone per visit
playerSchema.index({ sessionId: 1, createdAt: 1 });
playerSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 }); // removed 30 days after the visit

export const Player = mongoose.model('Player', playerSchema);