const express = require('express');
const router = express.Router();
const mongoose = require("mongoose");
const checkAuth = require("../middlewares/checkAuth");
const cloudinary = require("cloudinary").v2;
const User = require("../models/user")
const Contact = require("../models/contact")
const Chat = require("../models/chat")
const FileUpload = require("../middlewares/CloudinaryImageUpload")
const multer = require("multer");
const upload = multer();
const channelPopulateConfig = require("../utils/chanelPopulate");
const userPopulateConfig = require("../utils/userPopulate");
const chatPopulateConfig = require("../utils/chatPopulate");
const isOwnerOrAdmin = require("../middlewares/channel/isOwnerOrAdmin");
const isChangeAllowed = require("../middlewares/channel/isChangeAllowed");
const canMakeAdmis = require("../middlewares/channel/canMakeAdmis");
const checkisOwnerOrAdmin = require('../middlewares/channel/isOwnerOrAdmin');
const isMember = require('../middlewares/channel/isMember');
const uploadChatImages = require("../middlewares/CloudinaryChatImageUpload");
const uploadChatDocument = require("../middlewares/CloudinaryChatDocumentUpload");
const uploadChatVideo = require("../middlewares/CloudinaryChatVideoUpload");
router.post("/block", checkAuth, upload.none(), async (req, res) => {
    console.log(req.body);

    try {
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const { contactId, blockedUserId } = req.body;
        const contact = await Contact.findById(contactId);
        const blockedUser = await User.findById(blockedUserId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found." });
        }
        if (!blockedUser) {
            return res.status(404).json({ message: "User not found." });
        }
        const io = req.app.get('io');
        const updatedContact = await Contact.findByIdAndUpdate(contactId, {
            $addToSet: {
                blockedUserForThisChat: blockedUser._id
            }
        }, {
            new: true
        }).populate(channelPopulateConfig);



        io.to(reqUser.fireBaseId).emit("contactUpdated", updatedContact);
        io.to(blockedUser.fireBaseId).emit("contactUpdated", updatedContact);

        return res.status(200).json({ message: "User blocked successfully." });
    } catch (error) {
        console.error("Error blocking user:", error);
        return res.status(500).json({ message: "Failed to block user." });
    }
});

router.post("/unblock", checkAuth, upload.none(), async (req, res) => {
    try {
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const { contactId, userId } = req.body;
        const contact = await Contact.findById(contactId);
        const blockedUser = await User.findById(userId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found." });
        }
        if (!blockedUser) {
            return res.status(404).json({ message: "User not found." });
        }
        const io = req.app.get('io');
        const updatedContact = await Contact.findByIdAndUpdate(contactId, {
            $pull: {
                blockedUserForThisChat: blockedUser._id
            }
        }, {
            new: true
        }).populate(channelPopulateConfig);

        io.to(reqUser.fireBaseId).emit("contactUpdated", updatedContact);
        io.to(blockedUser.fireBaseId).emit("contactUpdated", updatedContact);

        return res.status(200).json({ message: "User unblocked successfully.", data: updatedContact });
    } catch (error) {
        console.error("Error unblocking user:", error);
        return res.status(500).json({ message: "Failed to unblock user." });
    }
});

router.post("/delete", checkAuth, upload.none(), async (req, res) => {
    try {
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const { contactId, alsoDeleteForOther } = req.body;
        const contact = await Contact.findById(contactId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found." });
        }

        const io = req.app.get('io');
        const deleteForBoth = alsoDeleteForOther === 'true' || alsoDeleteForOther === true;

        if (deleteForBoth) {
            // Find all messages in the chat before deleting them
            const messagesToDelete = await Chat.find({ forContact: contactId });

            // Delete messages in the chat
            await Chat.deleteMany({ forContact: contactId });

            // Find all members of this contact
            const memberIds = contact.members.map(m => m._id);
            const members = await User.find({ _id: { $in: memberIds } });

            // Delete the contact document
            await Contact.findByIdAndDelete(contactId);

            // Pull contact from all members' lists
            await User.updateMany(
                { _id: { $in: memberIds } },
                { $pull: { contacts: contactId } }
            );

            // Emit update to all members
            for (const member of members) {
                const updatedUser = await User.findById(member._id).populate(userPopulateConfig);
                io.to(member.fireBaseId).emit("userUpdated", updatedUser);
            }

            // Cleanup Cloudinary media for each deleted message if not used in any other message
            for (const message of messagesToDelete) {
                // Images
                if (message.images && message.images.length > 0) {
                    for (const image of message.images) {
                        if (image._id && image.cloudinaryPublicId) {
                            try {
                                const isImageUsed = await Chat.findOne({ "images._id": image._id });
                                if (!isImageUsed) {
                                    await cloudinary.uploader.destroy(image.cloudinaryPublicId, { resource_type: "image" });
                                }
                            } catch (err) {
                                console.error(`Error deleting image ${image.cloudinaryPublicId} from Cloudinary:`, err);
                            }
                        }
                    }
                }
                // Videos
                if (message.videos && message.videos.length > 0) {
                    for (const video of message.videos) {
                        if (video._id && video.cloudinaryPublicId) {
                            try {
                                const isVideoUsed = await Chat.findOne({ "videos._id": video._id });
                                if (!isVideoUsed) {
                                    await cloudinary.uploader.destroy(video.cloudinaryPublicId, { resource_type: "video" });
                                }
                            } catch (err) {
                                console.error(`Error deleting video ${video.cloudinaryPublicId} from Cloudinary:`, err);
                            }
                        }
                    }
                }
                // Documents
                if (message.documents && message.documents.length > 0) {
                    for (const doc of message.documents) {
                        if (doc._id && doc.cloudinaryPublicId) {
                            try {
                                const isDocUsed = await Chat.findOne({ "documents._id": doc._id });
                                if (!isDocUsed) {
                                    await cloudinary.uploader.destroy(doc.cloudinaryPublicId, { resource_type: "raw" });
                                }
                            } catch (err) {
                                console.error(`Error deleting document ${doc.cloudinaryPublicId} from Cloudinary:`, err);
                            }
                        }
                    }
                }
            }
        } else {
            // Only delete for current user: pull contact from current user's list
            await User.findByIdAndUpdate(reqUser._id, {
                $pull: { contacts: contactId }
            });

            const updatedUser = await User.findById(reqUser._id).populate(userPopulateConfig);
            io.to(reqUser.fireBaseId).emit("userUpdated", updatedUser);
        }

        return res.status(200).json({ success: true, message: "Chat deleted successfully." });
    } catch (error) {
        console.error("Error deleting chat:", error);
        return res.status(500).json({ message: "Failed to delete chat." });
    }
});

module.exports = router;