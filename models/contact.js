const mongoose = require("mongoose");
// Embedded object

const contactSchema = new mongoose.Schema(
  {
    contactType: {
      type: String,
      default: "person",
      enum: ["person", "group", "channel"],
      required: true,
    },
    membersPermissions: {
      sendMesseges: {
        type: Boolean,
        default: true,
      },
      sendMedia: {
        type: Boolean,
        default: true,
      },
      sendPhotos: {
        type: Boolean,
        default: true,
      },
      sendVideos: {
        type: Boolean,
        default: true,
      },
      sendFiles: {
        type: Boolean,
        default: true,
      },
      sendLocation: {
        type: Boolean,
        default: true,
      },
      changeChatInfo: {
        type: Boolean,
        default: true,
      },
      addUsers: {
        type: Boolean,
        default: true,
      },
      deleteMessages: {
        type: Boolean,
        default: true,
      },
    },
    name: { type: String }, // For group chats; optional for 1-to-1
    isGroup: { type: Boolean, default: false },
    members: [
      {
        _id: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        unread: {
          type: Number,
          default: 0,
        },
      },
    ],
    admins: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    blockedUserForThisChat: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    details: {
      profile: {
        type: {
          type: String,
          default: null,
          enum: ["image", "emoji", "initials", "ghost"],
        },
        imageUrl: { type: String, default: null },
        emoji: { type: String, default: null },
        initials: { type: String, default: null },
        bgColor: {
          type: String,
          default: null,
        },
      },
      type: {
        type: String,
        default: 'private',
        enum: ["private", "public"],
      },
    },
    removedMembers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    permissions: {
      addRemoveMembers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      deleteMessages: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      editGroupInfo: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      banMembers: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      addNewAdmins: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    },
    requiresApproval: {
      type: Boolean,
      default: false,
    },

    lastMessageTime: { type: Date }, // Users in chat
    lastMessage: { type: mongoose.Schema.Types.ObjectId, ref: "Chat" }, // Quick access to last message
  },
  { timestamps: true },
);

module.exports = mongoose.model("Contact", contactSchema);
