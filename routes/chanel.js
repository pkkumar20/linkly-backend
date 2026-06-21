const express = require('express');
const router = express.Router();
const mongoose = require("mongoose");
const checkAuth = require("../middlewares/checkAuth")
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

const ensureContactInMembersContacts = async (contactDoc, io) => {
    try {
        if (!contactDoc) return;
        const memberIds = contactDoc.members.map(m => m._id._id || m._id);
        for (const memberId of memberIds) {
            const memberUser = await User.findById(memberId);
            if (memberUser && !memberUser.contacts.some(id => id.toString() === contactDoc._id.toString())) {
                await User.findByIdAndUpdate(memberId, {
                    $push: { contacts: contactDoc._id }
                });
                const populatedContact = await Contact.findById(contactDoc._id).populate(channelPopulateConfig);
                io.to(memberUser.fireBaseId).emit("contactAdded", populatedContact);
            }
        }
    } catch (err) {
        console.error("Error in ensureContactInMembersContacts:", err);
    }
};

function getFirstLastInitials(input) {
    if (!input || input.trim() === "") return "";

    const words = input.trim().split(/\s+/);

    // Create a segmenter that splits strings by visual "graphemes" (what you actually see)
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

    // Helper function to safely grab the first visual character of a word
    const getFirstVisualChar = (word) => {
        const segments = Array.from(segmenter.segment(word));
        return segments[0]?.segment || "";
    };

    // Single word
    if (words.length === 1) {
        return getFirstVisualChar(words[0]).toUpperCase();
    }

    // Multiple words
    const first = getFirstVisualChar(words[0]).toUpperCase();
    const last = getFirstVisualChar(words[words.length - 1]).toUpperCase();

    return first + last;
}
// Define a test route for this router
// This will map to whatever prefix you set in app.js + '/'
router.post('/create', checkAuth, upload.single("file"), FileUpload, async (req, res) => {
    // 1. Grab the io instance and onlineUsers map from the express app
    try {
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const { name,
            profileType,
            members } = req.body;
        const newChanel = await Contact.create({
            name,
            contactType: "channel",
            owner: reqUser._id,
            admins: [reqUser._id],
            permissions: {
                addRemoveMembers: [reqUser._id],
                deleteMessages: [reqUser._id],
                editGroupInfo: [reqUser._id],
                banMembers: [reqUser._id],
                addNewAdmins: [reqUser._id],
            },
            details: {
                profile: {
                    type: profileType,
                    imageUrl:
                        profileType == "image" && req.body.image !== undefined
                            ? req.body.image.url
                            : null,
                    emoji:
                        profileType == "emoji" && req.body.emoji !== undefined
                            ? req.body.emoji
                            : null,
                    initials:
                        profileType == "initials" && req.body.name !== undefined
                            ? getFirstLastInitials(name)
                            : null,
                    bgColor:
                        (profileType == "initials" || profileType == "emoji") &&
                            req.body.color !== undefined
                            ? req.body.color
                            : null,
                },
            }, membersPermissions: {
                sendMedia: false,
                sendFiles: false,
                sendPhotos: false,
                sendVideos: false,
                sendMesseges: false,
                sendLocation: false,
                addUsers: false,
                changeChatInfo: false,

            }

        });

        let initialMembers = [{ _id: reqUser._id.toString(), unread: 0 }];
        if (members) {
            let parsedMembers = [];
            if (typeof members === 'string') {
                try {
                    parsedMembers = JSON.parse(members);
                    if (!Array.isArray(parsedMembers)) {
                        parsedMembers = [members];
                    }
                } catch (e) {
                    if (members.includes(',')) {
                        parsedMembers = members.split(',').map(m => m.trim());
                    } else {
                        parsedMembers = [members];
                    }
                }
            } else if (Array.isArray(members)) {
                parsedMembers = members;
            }

            parsedMembers.forEach((memberId) => {
                if (memberId && memberId.toString() !== reqUser._id.toString()) {
                    // Check if member is not already in the array
                    if (!initialMembers.some(m => m._id.toString() === memberId.toString())) {
                        initialMembers.push({ _id: memberId, unread: 0 });
                    }
                }
            });
        }
        newChanel.members = initialMembers;
        await newChanel.save();

        const upChanel = await Contact.findById(newChanel._id)
            .populate(
                channelPopulateConfig);
        const allMemberIds = upChanel.members.filter(m => m._id).map((m) => m._id._id || m._id);
        await User.updateMany(
            { _id: { $in: allMemberIds } },
            { $push: { contacts: newChanel._id } },
        );
        const chanelCreateLabel = await Chat.create({
            chatType: "label",
            forContact: newChanel._id,
            recievers: upChanel.members.filter(m => m._id).map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelCreated",
                creatorId: reqUser._id,
            },
        });
        await chanelCreateLabel.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        const chanelJoinedLabel = await Chat.create({
            chatType: "label",
            forContact: newChanel._id,
            recievers: upChanel.members.filter(m => m._id).map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelJoined",
                creatorId: reqUser._id,
            },
        });
        await chanelJoinedLabel.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        upChanel.lastMessage = chanelJoinedLabel;
        upChanel.lastMessageTime = chanelJoinedLabel.time;
        await upChanel.save();
        const io = req.app.get('io');
        const memberFirebaseIds = upChanel.members
            .filter((m) => m._id && m._id.fireBaseId)
            .map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach(async (firebaseId) => {

            io.to(firebaseId).emit("groupCreated", upChanel);
            io.to(firebaseId).emit("receiveMessage", chanelCreateLabel, {
                id: upChanel._id,
            });
            io.to(firebaseId).emit("receiveMessage", chanelJoinedLabel, {
                id: upChanel._id,
            });
        });
        chanelCreateLabel.delivered = true;
        chanelJoinedLabel.delivered = true;
        await chanelCreateLabel.save();
        await chanelJoinedLabel.save();
        res.status(200).json({ message: "Channel created successfully", data: upChanel })
    } catch (error) {
        console.log(error);
        return res.status(400).json({
            sucess: false,
            error,
            message: "Something went wrong"
        });
    }

});
router.post('/add-member', checkAuth, upload.none(), async (req, res) => {
    try {
        let { channelId, memberIds } = req.body;
        const channel = await Contact.findById(channelId);
        if (!channel) {
            return res.status(404).json({ message: "Channel not found" });
        }
        const members = await User.find({ _id: { $in: memberIds } });
        if (!members) {
            return res.status(404).json({ message: "Members not found" });
        }

        const existingMemberIds = channel.members.map((m) => m._id.toString());
        const newMemberIds = memberIds.filter((id) => !existingMemberIds.includes(id));

        if (newMemberIds.length === 0) {
            return res.status(409).json({ message: "Members already exist in the channel" });
        }

        // Use the filtered list for further operations
        memberIds = newMemberIds;

        const updatChannelOperations = memberIds.map((memberId) => ({
            updateOne: {
                filter: { _id: channel._id },
                update: {
                    $pull: {
                        removedMembers: new mongoose.Types.ObjectId(memberId),
                    },
                    $addToSet: {
                        members: {
                            _id: new mongoose.Types.ObjectId(memberId),
                            unread: 0,
                        },
                    },
                },
            },
        }));
        await Contact.bulkWrite(updatChannelOperations);
        const updateUsersOperations = memberIds.map((memberId) => ({
            updateOne: {
                filter: { _id: memberId },
                update: {
                    $addToSet: {
                        contacts: new mongoose.Types.ObjectId(channel._id),
                    },
                },
            },
        }));

        await User.bulkWrite(updateUsersOperations);
        const upChannel = await Contact.findById(channel._id)
            .populate(channelPopulateConfig);

        const upUser = await User.findOne({ fireBaseId: req.user.uid })
            .populate(userPopulateConfig);
        const newlyAddedIds = memberIds.filter((memberId) =>
            upChannel.members.some((m) => m._id._id.toString() === memberId));
        const newMessages = [];
        let latestMessage = null;
        if (newlyAddedIds.length > 0) {
            for (const memberId of newlyAddedIds) {
                const newMessage = await Chat.create({
                    chatType: "label",
                    forContact: upChannel._id,
                    recievers: upChannel.members.map((m) => m._id._id || m._id), // Single receiver
                    seenBy: [upUser._id], // Will be marked as seen by creator later if needed
                    delivered: false,
                    systemMessage: {
                        type: "channelMemberAdded",
                        creatorId: upUser._id,
                        memberId: new mongoose.Types.ObjectId(memberId),
                    },
                });
                await newMessage.populate({
                    path: "sender systemMessage.creatorId systemMessage.memberId",
                    select: "name lastName username profile fireBaseId",
                });
                newMessages.push(newMessage);
                latestMessage = newMessage;
            }
        }
        const latestChannel = await Contact
            .findByIdAndUpdate(upChannel._id, {
                lastMessageTime: latestMessage.time,
                lastMessage: latestMessage._id,
            }, { new: true })
            .populate(channelPopulateConfig);
        const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId);
        const io = req.app.get('io');
        memberFirebaseIds.forEach(async (firebaseId) => {
            const UserData = await User.findOne({
                fireBaseId: firebaseId,
            }).populate(userPopulateConfig);

            io.to(firebaseId).emit("userUpdated", UserData);
            newMessages.forEach((newMessage) => {
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
        });
        return res.status(200).json({
            success: true,
            message: "Added sucessfully",
            user: upUser,
            contact: latestChannel,
        });
    } catch (error) {
        console.log(error);
        return res.status(400).json({
            sucess: false,
            error,
            message: "Something went wrong"
        });
    }
});

router.post("/change-type", checkAuth, upload.none(), async (req, res) => {
    try {
        const { channelId, type } = req.body;
        console.log(channelId, type)
        const channel = await Contact.findById(channelId);
        if (!channel) {
            return res.status(404).json({ message: "Channel not found" });
        }
        if (type) {
            channel.details.type = type;
        }
        await channel.save();
        const updatedChannel = await Contact.findById(channelId)
            .populate(channelPopulateConfig);
        const io = req.app.get('io');
        const memberFirebaseIds = updatedChannel.members.map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach(async (firebaseId) => {
            io.to(firebaseId).emit("channelUpdated", updatedChannel);
        });
        return res.status(200).json({
            success: true,
            message: "Channel updated successfully",
            channel: updatedChannel,
        });
    } catch (error) {
        console.log(error);
        return res.status(400).json({
            sucess: false,
            error,
            message: "Something went wrong"
        });
    }
});

router.post(
    "/update-channel",
    checkAuth,
    upload.single("file"),
    FileUpload,
    isChangeAllowed,
    async (req, res) => {
        try {
            let { channelId } = req.body;
            const channel = await Contact.findById(channelId);
            if (!channel) {
                return res.status(404).json({ message: "Channel not found" });
            }

            const updateData = {
                name: "",
                details: {
                    profile: {
                        type: null,
                        imageUrl: null,
                        emoji: null,
                        initials: null,
                        bgColor: null,
                    },
                },
            };

            updateData.name = req.body.name;
            if (req.body.image !== undefined) {
                updateData.details.profile.imageUrl = req.body.image.url;
                updateData.details.profile.type = "image";
            } else if (req.body.emoji !== undefined) {
                updateData.details.profile.emoji = req.body.emoji;
                updateData.details.profile.bgColor = req.body.color;
                updateData.details.profile.type = "emoji";
            } else {
                if (channel.details.profile.type == "initials") {
                    updateData.details.profile.bgColor = req.body.color;
                    updateData.details.profile.initials = getFirstLastInitials(
                        req.body.name,
                    );
                    updateData.details.profile.type = "initials";

                } else {
                    updateData.details.profile.bgColor = channel.details.profile.bgColor;
                    updateData.details.profile.initials = channel.details.profile.initials;
                    updateData.details.profile.emoji = channel.details.profile.emoji;
                    updateData.details.profile.imageUrl = channel.details.profile.imageUrl;
                    updateData.details.profile.type = channel.details.profile.type;
                }

            }

            const updatedResult = await Contact.findByIdAndUpdate(
                req.body.channelId,
                { $set: updateData },
                { new: true }
            ).populate(channelPopulateConfig);

            if (!updatedResult) {
                return res.status(404).json({
                    success: false,
                    message: "channel not found",
                });
            }

            const io = req.app.get("io");
            const memberFirebaseIds = updatedResult.members
                .filter((m) => m && m._id && m._id.fireBaseId)
                .map((m) => m._id.fireBaseId);

            memberFirebaseIds.forEach((firebaseId) => {
                io.to(firebaseId).emit("channelUpdated", updatedResult);
            });

            res.status(200).json({ success: true, channel: updatedResult });
        } catch (error) {
            console.log(error);
            res.status(500).json({ success: false, message: "Internal server error" });
        }
    }
);

router.post("/add-admin", checkAuth, upload.none(), canMakeAdmis, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic $addToSet - adds only if missing, super fast
        const updatedChannel = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $addToSet: {
                        admins: userId,
                        "permissions.addRemoveMembers": userId,
                        "permissions.deleteMessages": userId,
                        "permissions.banMembers": userId,
                        "permissions.editGroupInfo": userId,
                        "permissions.addNewAdmins": userId,
                    },
                },
                { new: true },
            )
            .populate(channelPopulateConfig);

        if (!updatedChannel) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }

        // Fast emit using populated firebaseIds
        const memberFirebaseIds = updatedChannel.members.map((m) => m._id.fireBaseId);
        const io = req.app.get("io");
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", updatedChannel);
        });

        const adminData = updatedChannel.admins.find(
            (admin) => admin._id.toString() === userId,
        );
        res.status(200).json({ success: true, channel: updatedChannel, adminData });
    } catch (error) {
        console.error("Add admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});
router.post("/remove-admin", checkAuth, upload.none(), checkisOwnerOrAdmin, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic update - FASTEST approach
        const updateResult = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $pull: {
                        admins: userId,
                        "permissions.addRemoveMembers": userId,
                        "permissions.deleteMessages": userId,
                        "permissions.banMembers": userId,
                        "permissions.editGroupInfo": userId,
                        "permissions.addNewAdmins": userId,
                    },
                },
                { new: true }, // Return updated doc
            )
            .populate(channelPopulateConfig);

        if (!updateResult) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }

        // Extract firebaseIds from populated members (fast array map)
        const memberFirebaseIds = updateResult.members.map(
            (m) => m._id.fireBaseId,
        ); // Populated! Works
        const io = req.app.get("io");
        // Emit to online members only (no extra DB query)
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", updateResult);
        });

        res.status(200).json({ success: true, channel: updateResult });
    } catch (error) {
        console.error("remove admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});
router.post("/block-user", checkAuth, upload.none(), isOwnerOrAdmin, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic $addToSet - adds only if missing, super fast
        const updatedChannel = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $pull: {
                        admins: userId,
                        "permissions.addRemoveMembers": userId,
                        "permissions.deleteMessages": userId,
                        "permissions.banMembers": userId,
                        "permissions.editGroupInfo": userId,
                        "permissions.addNewAdmins": userId,
                        members: { _id: userId },
                    },
                    $addToSet: {
                        removedMembers: userId,
                    },
                },
                { new: true },
            )
            .populate(channelPopulateConfig);

        if (!updatedChannel) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }
        const removedUser = await User.findByIdAndUpdate(
            userId,
            {
                $pull: {
                    contacts: channelId,
                },
            },
            { new: true },
        ).populate(userPopulateConfig);
        if (!removedUser) {
            return res
                .status(404)
                .json({ success: false, error: "User not found" });
        }
        // Fast emit using populated firebaseIds

        const io = req.app.get("io");
        io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const newMessage = await Chat.create({
            chatType: "label",
            forContact: updatedChannel._id,
            recievers: updatedChannel.members.map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelMemberBlocked",
                creatorId: reqUser._id,
                memberId: removedUser._id,
            },
        });
        await newMessage.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        const upChanel = await Contact.findByIdAndUpdate(channelId, { lastMessage: newMessage._id, lastMessageTime: newMessage.createdAt }, { new: true }).populate(channelPopulateConfig)
        const memberFirebaseIds = upChanel.members.map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", upChanel);
            io.to(firebaseId).emit("receiveMessage", newMessage, {
                id: upChanel._id,
            });
        });
        res.status(200).json({ success: true, channel: updatedChannel });
    } catch (error) {
        console.error("Add admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});
router.post("/unblock-user", checkAuth, upload.none(), isOwnerOrAdmin, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic $addToSet - adds only if missing, super fast
        const updatedChannel = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $addToSet: {
                        members: {
                            _id: new mongoose.Types.ObjectId(userId),
                            unread: 0,
                        },
                    },
                    $pull: {
                        removedMembers: userId,
                    },
                },
                { new: true },
            )
            .populate(channelPopulateConfig);

        if (!updatedChannel) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }
        const addedUser = await User.findByIdAndUpdate(
            userId,
            {
                $addToSet: {
                    contacts: channelId,
                },
            },
            { new: true },
        ).populate(userPopulateConfig);
        if (!addedUser) {
            return res
                .status(404)
                .json({ success: false, error: "User not found" });
        }
        // Fast emit using populated firebaseIds

        const io = req.app.get("io");
        io.to(addedUser.fireBaseId).emit("userUpdated", addedUser);
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const newMessage = await Chat.create({
            chatType: "label",
            forContact: updatedChannel._id,
            recievers: updatedChannel.members.map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelMemberUnBlocked",
                creatorId: reqUser._id,
                memberId: addedUser._id,
            },
        });
        await newMessage.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        const upChanel = await Contact.findByIdAndUpdate(channelId, { lastMessage: newMessage._id, lastMessageTime: newMessage.createdAt }, { new: true }).populate(channelPopulateConfig)
        const memberFirebaseIds = upChanel.members.map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", upChanel);
            io.to(firebaseId).emit("receiveMessage", newMessage, {
                id: upChanel._id,
            });
        });
        res.status(200).json({ success: true, channel: updatedChannel });
    } catch (error) {
        console.error("Add admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});
router.post("/remove-user", checkAuth, upload.none(), isMember, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic $addToSet - adds only if missing, super fast
        const updatedChannel = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $pull: {
                        admins: userId,
                        "permissions.addRemoveMembers": userId,
                        "permissions.deleteMessages": userId,
                        "permissions.banMembers": userId,
                        "permissions.editGroupInfo": userId,
                        "permissions.addNewAdmins": userId,
                        members: { _id: userId },
                    },
                },
                { new: true },
            )
            .populate(channelPopulateConfig);

        if (!updatedChannel) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }
        const removedUser = await User.findByIdAndUpdate(
            userId,
            {
                $pull: {
                    contacts: channelId,
                },
            },
            { new: true },
        ).populate(userPopulateConfig);
        if (!removedUser) {
            return res
                .status(404)
                .json({ success: false, error: "User not found" });
        }
        // Fast emit using populated firebaseIds

        const io = req.app.get("io");
        io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const newMessage = await Chat.create({
            chatType: "label",
            forContact: updatedChannel._id,
            recievers: updatedChannel.members.map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelMemberRemoved",
                creatorId: reqUser._id,
                memberId: removedUser._id,
            },
        });
        await newMessage.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        const upChanel = await Contact.findByIdAndUpdate(channelId, { lastMessage: newMessage._id, lastMessageTime: newMessage.createdAt }, { new: true }).populate(channelPopulateConfig)
        const memberFirebaseIds = upChanel.members.map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", upChanel);
            io.to(firebaseId).emit("receiveMessage", newMessage, {
                id: upChanel._id,
            });
        });
        res.status(200).json({ success: true, channel: updatedChannel });
    } catch (error) {
        console.error("Add admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});
router.post("/leave-channel", checkAuth, upload.none(), isMember, async (req, res) => {
    try {
        const { channelId, userId } = req.body;

        // Single atomic $addToSet - adds only if missing, super fast
        const updatedChannel = await Contact
            .findByIdAndUpdate(
                channelId,
                {
                    $pull: {
                        admins: userId,
                        "permissions.addRemoveMembers": userId,
                        "permissions.deleteMessages": userId,
                        "permissions.banMembers": userId,
                        "permissions.editGroupInfo": userId,
                        "permissions.addNewAdmins": userId,
                        members: { _id: userId },
                    },
                },
                { new: true },
            )
            .populate(channelPopulateConfig);

        if (!updatedChannel) {
            return res
                .status(404)
                .json({ success: false, error: "Channel not found" });
        }
        const removedUser = await User.findByIdAndUpdate(
            userId,
            {
                $pull: {
                    contacts: channelId,
                },
            },
            { new: true },
        ).populate(userPopulateConfig);
        if (!removedUser) {
            return res
                .status(404)
                .json({ success: false, error: "User not found" });
        }
        // Fast emit using populated firebaseIds

        const io = req.app.get("io");
        io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const newMessage = await Chat.create({
            chatType: "label",
            forContact: updatedChannel._id,
            recievers: updatedChannel.members.map((m) => m._id._id || m._id),
            seenBy: [reqUser._id],
            delivered: false,
            systemMessage: {
                type: "channelMemberLeft",
                creatorId: reqUser._id,
                memberId: removedUser._id,
            },
        });
        await newMessage.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
        });
        const upChanel = await Contact.findByIdAndUpdate(channelId, { lastMessage: newMessage._id, lastMessageTime: newMessage.createdAt }, { new: true }).populate(channelPopulateConfig)
        const memberFirebaseIds = upChanel.members.map((m) => m._id.fireBaseId);
        memberFirebaseIds.forEach((firebaseId) => {

            io.to(firebaseId).emit("adminsUpdated", upChanel);
            io.to(firebaseId).emit("receiveMessage", newMessage, {
                id: upChanel._id,
            });
        });
        res.status(200).json({ success: true, channel: updatedChannel });
    } catch (error) {
        console.error("Add admin error:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

router.post(
    "/send-images",
    checkAuth,
    upload.array("images"), // max 10 images
    uploadChatImages,
    async (req, res) => {
        try {
            console.log("image");
            console.log(req.body);


            const { contactId, caption } = req.body;
            const channel = await Contact.findById(contactId).populate(channelPopulateConfig);
            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const images = req.body.images; // [{url, name}, ...]
            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: images.length > 1 ? "album" : "photo",       // optional caption
                chatType: "image",
                images: images,
                delivered: false,
                recievers: channel.members.map((m) => m._id._id || m._id),
                forContact: channel._id,
                caption: caption,
            });
            // Populate and emit via socket just like text messages
            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");
            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, {
                id: channel._id,
            });
            await ensureContactInMembersContacts(channel, io);
            const latestChannel = await Contact
                .findByIdAndUpdate(channel._id, {
                    lastMessageTime: newMessage.createdAt,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId);
            memberFirebaseIds.forEach((firebaseId) => {
                io.to(firebaseId).emit("channelUpdated", latestChannel);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            // Emit to sender & receivers...
            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    }
);
router.post(
    "/send-videos",
    checkAuth,
    upload.array("videos"),
    uploadChatVideo,
    async (req, res) => {
        try {
            const { contactId, caption } = req.body;
            console.log("video");
            console.log(req.body);

            const channel = await Contact.findById(contactId).populate(channelPopulateConfig);
            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const videos = req.body.videos; // populated by uploadChatImages middleware
            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: videos.length > 1 ? "album" : "video",       // optional caption
                chatType: "video",
                videos: videos,
                delivered: false,
                recievers: channel.members.map((m) => m._id._id || m._id),
                forContact: channel._id,
                caption: caption,
            });
            // Populate and emit via socket just like text messages
            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");
            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, {
                id: channel._id,
            });
            await ensureContactInMembersContacts(channel, io);
            const latestChannel = await Contact
                .findByIdAndUpdate(channel._id, {
                    lastMessageTime: newMessage.createdAt,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId);
            memberFirebaseIds.forEach((firebaseId) => {
                io.to(firebaseId).emit("channelUpdated", latestChannel);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            // Emit to sender & receivers...
            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    }
);
router.post(
    "/send-documents",
    checkAuth,
    upload.array("documents"),
    uploadChatDocument,
    async (req, res) => {
        try {

            const { contactId, caption } = req.body;

            console.log("document");
            console.log(req.body);

            const channel = await Contact.findById(contactId).populate(channelPopulateConfig);
            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const document = req.body.document; // [{url, name}, ...]
            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: document.length > 1 ? `album , ${document[document.length - 1].name}` : document[0].name,       // optional caption
                chatType: "document",
                documents: document,
                delivered: false,
                recievers: channel.members.map((m) => m._id._id || m._id),
                forContact: channel._id,
                caption: caption,
            });
            // Populate and emit via socket just like text messages
            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");
            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, {
                id: channel._id,
            });
            await ensureContactInMembersContacts(channel, io);
            const latestChannel = await Contact
                .findByIdAndUpdate(channel._id, {
                    lastMessageTime: newMessage.createdAt,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId);
            memberFirebaseIds.forEach((firebaseId) => {
                io.to(firebaseId).emit("channelUpdated", latestChannel);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            // Emit to sender & receivers...
            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    }
);


// ── Download proxy: streams file from Cloudinary with correct filename ───────
router.get("/download-proxy", async (req, res) => {
    try {
        const { url, name } = req.query;
        if (!url) return res.status(400).json({ error: "Missing url parameter" });

        const https = require(url.startsWith('https') ? 'https' : 'http');

        https.get(url, (proxyRes) => {
            const filename = name || 'download';
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
            if (proxyRes.headers['content-type']) {
                res.setHeader('Content-Type', proxyRes.headers['content-type']);
            }
            if (proxyRes.headers['content-length']) {
                res.setHeader('Content-Length', proxyRes.headers['content-length']);
            }
            proxyRes.pipe(res);
        }).on('error', (err) => {
            console.error("Download proxy error:", err);
            res.status(500).json({ error: "Failed to fetch file" });
        });
    } catch (error) {
        console.error("Download proxy error:", error);
        res.status(500).json({ error: error.message });
    }
});

router.get("/left-owned", checkAuth, async (req, res) => {
    try {
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) {
            return res.status(404).json({ success: false, message: "User not found" });
        }
        const leftChannels = await Contact.find({
            contactType: "channel",
            owner: reqUser._id,
            _id: { $nin: reqUser.contacts }
        }).populate(channelPopulateConfig);

        res.status(200).json({ success: true, data: leftChannels });
    } catch (error) {
        console.error("Error fetching left-owned channels:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

router.post("/join-again", checkAuth, upload.none(), async (req, res) => {
    try {
        const { channelId } = req.body;
        if (!channelId) {
            return res.status(400).json({ success: false, message: "channelId is required" });
        }
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) {
            return res.status(404).json({ success: false, message: "User not found" });
        }
        const channel = await Contact.findById(channelId);
        if (!channel) {
            return res.status(404).json({ success: false, message: "Channel not found" });
        }
        if (channel.owner.toString() !== reqUser._id.toString()) {
            return res.status(403).json({ success: false, message: "You are not the owner of this channel" });
        }

        await User.findByIdAndUpdate(reqUser._id, {
            $addToSet: { contacts: channel._id }
        });

        const updatedChannel = await Contact.findByIdAndUpdate(
            channel._id,
            {
                $addToSet: {
                    members: { _id: reqUser._id, unread: 0 },
                    admins: reqUser._id,
                    "permissions.addRemoveMembers": reqUser._id,
                    "permissions.deleteMessages": reqUser._id,
                    "permissions.editGroupInfo": reqUser._id,
                    "permissions.banMembers": reqUser._id,
                    "permissions.addNewAdmins": reqUser._id,
                }
            },
            { new: true }
        ).populate(channelPopulateConfig);

        const io = req.app.get("io");
        const upUser = await User.findById(reqUser._id).populate(userPopulateConfig);
        io.to(upUser.fireBaseId).emit("contactAdded", updatedChannel);

        res.status(200).json({
            success: true,
            message: "Rejoined channel successfully",
            user: upUser,
            contact: updatedChannel
        });
    } catch (error) {
        console.error("Error rejoining channel:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Export the router so it can be used in app.js
module.exports = router;
