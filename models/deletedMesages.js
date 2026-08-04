// models/DeletedMessage.js
const mongoose = require('mongoose');

const deletedMessageSchema = new mongoose.Schema({
  messageId: { type: String, required: true }, // The original _id of the deleted message
  forContact: { type: mongoose.Schema.Types.ObjectId, ref: "Contact" },   // The chat it belonged to
  deletedAt: { type: Date, default: Date.now }
});

// Optional: Auto-delete logs after 30 days so this table doesn't grow forever!
deletedMessageSchema.index({ deletedAt: 1 }, { expireAfterSeconds: 2592000 });

module.exports = mongoose.model('DeletedMessage', deletedMessageSchema);