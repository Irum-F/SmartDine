import mongoose from 'mongoose';

// One line in the table's shared cart. Its _id is the line id the phones use.
const cartLineSchema = new mongoose.Schema({
  playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Player', required: true },
  menuItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem', required: true },
  variantName: String,
  modifiers: [{ _id: false, group: String, option: String }],
  qty: { type: Number, min: 1, max: 50, required: true },
  notes: { type: String, default: '' },
  shared: { type: Boolean, default: false },
  sharedWith: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Player' }], // empty = everyone at the table
  addedAt: { type: Date, default: Date.now },
});

const tableSessionSchema = new mongoose.Schema(
  {
    restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Restaurant', required: true },
    tableId: { type: mongoose.Schema.Types.ObjectId, ref: 'Table', required: true },
    tableNumber: { type: Number, required: true },
    status: { type: String, enum: ['open', 'closed'], default: 'open' },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', required: true },
    closedAt: { type: Date },
    lastActivityAt: { type: Date, default: Date.now }, // to auto-close forgotten tables
    closedAt: Date,
    closedReason: { type: String, enum: ['staff', 'idle'] },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    billMinor: Number,
    paymentMethod: { type: String, enum: ['upi', 'cash', 'card', 'other'] },
    tableName: String,
    gameLockUntil: Date, // a game is running at this table until this time
    lastRenamedAt: Date,
    cart: { type: [cartLineSchema], default: [] },
  },
  { timestamps: true }
);

tableSessionSchema.index(
  { tableId: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } }
);
tableSessionSchema.index({ restaurantId: 1, status: 1 });

export const TableSession = mongoose.model('TableSession', tableSessionSchema);