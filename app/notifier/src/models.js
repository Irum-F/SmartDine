import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Only the fields the notifier reads. The API owns these collections and their indexes.
export const Restaurant = mongoose.model(
  'Restaurant',
  new mongoose.Schema(
    { name: String, timezone: String, currency: String, locale: String, report: { enabled: Boolean, email: String } },
    { collection: 'restaurants' }
  )
);

export const TableSession = mongoose.model(
  'TableSession',
  new mongoose.Schema(
    { restaurantId: ObjectId, tableNumber: Number, status: String, closedAt: Date, billMinor: Number, paymentMethod: String },
    { collection: 'tablesessions' }
  )
);

export const Order = mongoose.model(
  'Order',
  new mongoose.Schema(
    {
      restaurantId: ObjectId,
      status: String,
      placedBy: String,
      totalMinor: Number,
      guestPhone: String,
      items: [{ _id: false, name: String, qty: Number, unitPriceMinor: Number }],
    },
    { collection: 'orders', timestamps: { createdAt: true, updatedAt: false } }
  )
);

export const AuditLog = mongoose.model(
  'AuditLog',
  new mongoose.Schema({ restaurantId: ObjectId, action: String, summary: String, createdAt: Date }, { collection: 'auditlogs' })
);

// Owned by the notifier: one row per restaurant per business day, so a report is sent only once (fix 3)
const reportSchema = new mongoose.Schema(
  {
    restaurantId: { type: ObjectId, required: true },
    businessDate: { type: String, required: true }, // "2026-12-01"
    status: { type: String, enum: ['sending', 'sent', 'skipped', 'retry', 'failed'], required: true },
    attempts: { type: Number, default: 0 },
    sentAt: Date,
    messageId: String,
    error: String,
  },
  { collection: 'reports', timestamps: true, versionKey: false }
);
reportSchema.index({ restaurantId: 1, businessDate: 1 }, { unique: true });
export const Report = mongoose.model('Report', reportSchema);

// Only for the safety-net purge of numbers on players
export const Player = mongoose.model(
  'Player',
  new mongoose.Schema({ phone: String }, { collection: 'players', timestamps: { createdAt: true, updatedAt: false } })
);