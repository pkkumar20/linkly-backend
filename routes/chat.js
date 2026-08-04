const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2;
const checkAuth = require("../middlewares/checkAuth");
const User = require("../models/user");
const Contact = require("../models/contact");
const Chat = require("../models/chat");
const DeletedMessage = require("../models/deletedMesages");
const multer = require("multer");
const upload = multer();
const uploadChatDocument = require("../middlewares/CloudinaryChatDocumentUpload");
const uploadChatImages = require("../middlewares/CloudinaryChatImageUpload");
const uploadChatVideo = require("../middlewares/CloudinaryChatVideoUpload");
const chatPopulateConfig = require("../utils/chatPopulate");
const userPopulateConfig = require("../utils/userPopulate");
const chanelPopulateConfig = require("../utils/chanelPopulate");
const groupPopulateConfig = require("../utils/groupPopulated");
const chat = require("../models/chat");
const ensureContactInMembersContacts = async (contactDoc, io) => {
    try {
        if (!contactDoc) return;
        const memberIds = contactDoc.members.map(m => m._id._id || m._id);
        for (const memberId of memberIds) {
            const memberUser = await User.findById(memberId)


            if (memberUser && !memberUser.contacts.some(id => id.toString() === contactDoc._id.toString())) {

                await User.findByIdAndUpdate(memberId, {
                    $push: { contacts: contactDoc._id }
                });
                const populatedContact = await Contact.findById(contactDoc._id).populate(chanelPopulateConfig);
                io.to(memberUser.fireBaseId).emit("contactAdded", populatedContact);
            }
        }
    } catch (err) {
        console.error("Error in ensureContactInMembersContacts:", err);
    }
};

// GET /chat/:contactId?skip=50&limit=50
// Load older messages for a specific chat with pagination
router.get("/:contactId", checkAuth, async (req, res) => {
    try {
        const { contactId } = req.params;
        const skip = parseInt(req.query.skip) || 0;
        const limit = parseInt(req.query.limit) || 50;

        const messages = await Chat.find({ forContact: contactId })
            .sort({ time: -1 }) // newest first
            .skip(skip)
            .limit(limit)
            .populate(chatPopulateConfig);
        const sorted = messages.reverse();

        res.status(200).json({
            forContact: contactId,
            success: true,
            messages: sorted,
            hasMore: messages.length === limit, // false = no more older messages
        });
    } catch (error) {
        console.error("Error fetching messages:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/reply", checkAuth, upload.array("documents"),
    uploadChatDocument, async (req, res) => {
        try {
            const { contactId, chatId } = req.body;

            if (!mongoose.Types.ObjectId.isValid(chatId)) {
                return res.status(400).json({ success: false, message: "Cannot reply to a message that hasn't finished sending." });
            }

            const chat = await Chat.findById(chatId);
            if (!chat) {
                return res.status(404).json({ success: false, message: "Chat not found" });
            }
            const contact = await Contact.findById(contactId);
            if (!contact) {
                return res.status(404).json({ success: false, message: "Contact not found" });
            }
            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const isChannel = contact.contactType === "channel";
            const isGroup = contact.contactType === "group";
            const memberIds = contact.members.map((m) => m._id._id || m._id);

            const reqChatType = req.body.chatType || "person";
            let contentText = req.body.content || "";
            if (!contentText && req.body.document && req.body.document.length > 0) {
                if (reqChatType === "image") contentText = req.body.document.length > 1 ? "Album" : "Photo";
                else if (reqChatType === "video") contentText = req.body.document.length > 1 ? "Album" : "Video";
                else contentText = req.body.document.length > 1 ? `Album, ${req.body.document[req.body.document.length - 1].name}` : req.body.document[0].name;
            }

            const reply = await Chat.create({
                sender: reqUser._id,
                content: contentText,
                chatType: reqChatType,
                forContact: contact._id,
                recievers: memberIds,
                seenBy: [reqUser._id],
                delivered: false,
                documents: reqChatType === "document" ? (req.body.document || []) : [],
                images: reqChatType === "image" ? (req.body.document || []) : [],
                videos: reqChatType === "video" ? (req.body.document || []) : [],
                replyDetails: {
                    isReply: true,
                    repliedMessage: chatId
                }
            });

            await Chat.findByIdAndUpdate(chatId, {
                $set: { "isUsedTo.reply": true },
                $addToSet: { "isUsedTo.replyIds": reply._id }
            });


            const latestSender = await User.findById(reqUser._id).populate(userPopulateConfig);
            const populatedReply = await Chat.findById(reply._id).populate(chatPopulateConfig);

            const io = req.app.get("io");

            // Broadcast back to sender
            io.to(reqUser.fireBaseId).emit("messageCreted", populatedReply, { id: contact._id });
            io.to(reqUser.fireBaseId).emit("userUpdated", latestSender);

            // Update contact last message
            contact.lastMessage = reply._id;
            contact.lastMessageTime = reply.time;
            await contact.save();

            const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contact, io);
            const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }).populate(chanelPopulateConfig);


            // Broadcast to receivers
            for (const receiverId of memberIds) {
                const receiverUser = await User.findById(receiverId).populate(userPopulateConfig);
                if (receiverUser) {
                    if (isChannel || isGroup) {
                        io.to(receiverUser.fireBaseId).emit(isChannel ? "channelUpdated" : "groupUpdated", updatedContact);
                    } else {
                        io.to(receiverUser.fireBaseId).emit("userUpdated", receiverUser);
                    }
                    io.to(receiverUser.fireBaseId).emit("receiveMessage", populatedReply, { id: contact._id });
                }
            }

            res.status(200).json({
                success: true,
                message: populatedReply,
                chat: populatedReply
            });
        } catch (error) {
            console.error("Error creating reply:", error);
            res.status(500).json({ success: false, message: "Internal server error" });
        }
    });

// POST /chat/forward
// Forward multiple messages to multiple contacts
router.post("/forward", checkAuth, async (req, res) => {
    try {

        const { contactId, messageIds } = req.body;


        if (!contactId || !contactId.length || !messageIds || !messageIds.length) {
            return res.status(400).json({ success: false, message: "Missing contactId or messageIds" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);
        const io = req.app.get("io");


        const validMessageIds = messageIds.filter(id => mongoose.Types.ObjectId.isValid(id));

        if (validMessageIds.length === 0) {
            return res.status(400).json({ success: false, message: "Cannot forward a message that hasn't finished sending." });
        }

        const forwardedMessages = [];


        // Fetch the updated messages to copy their content
        const fetchedMessages = await Chat.find({ _id: { $in: validMessageIds } });

        // Preserve exact order of validMessageIds as requested by the user
        const originalMessages = validMessageIds
            .map(id => fetchedMessages.find(m => m._id.toString() === id.toString()))
            .filter(Boolean);

        const contact = await Contact.findById(contactId);
        if (!contact)
            return res.status(404).json({ success: false, message: "Contact not found" });
        const memberIds = contact.members.map((m) => m._id._id || m._id);

        await ensureContactInMembersContacts(contact, io);

        // Pre-fetch receiver users once
        const receiverUsers = await User.find({ _id: { $in: memberIds } });

        const baseTime = Date.now();
        let timeOffset = 0;

        const docsToInsert = originalMessages.map((originalMsg) => {
            let fwdFromId = originalMsg.sender;
            if (originalMsg.ForwardedDetails && originalMsg.ForwardedDetails.isForwarded) {
                fwdFromId = originalMsg.ForwardedDetails.forwardedFrom;
            }
            const doc = {
                sender: reqUser._id,
                content: originalMsg.content,
                chatType: originalMsg.chatType,
                forContact: contact._id,
                recievers: memberIds,
                seenBy: [reqUser._id],
                delivered: false,
                documents: originalMsg.documents,
                images: originalMsg.images,
                videos: originalMsg.videos,
                caption: originalMsg.caption,
                ForwardedDetails: {
                    isForwarded: true,
                    forwardedFrom: fwdFromId,
                    forwardedMessage: originalMsg._id
                },
                locationDetails: originalMsg.locationDetails,
                contactDetails: originalMsg.contactDetails,
                time: new Date(baseTime + timeOffset)
            };
            timeOffset += 10;
            return doc;
        });

        // Batch insert created chats
        const createdChats = await Chat.insertMany(docsToInsert);

        // Update original messages
        const originalIds = originalMessages.map(m => m._id);
        const createdIds = createdChats.map(c => c._id);
        await Chat.updateMany(
            { _id: { $in: originalIds } },
            { $set: { "isUsedTo.forward": true }, $addToSet: { "isUsedTo.forwardIds": { $each: createdIds } } }
        );

        // Update contact last message & unread counts
        const lastCreated = createdChats[createdChats.length - 1];
        contact.lastMessage = lastCreated._id;
        contact.lastMessageTime = lastCreated.time;
        await contact.save();

        const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
        const updatedContact = await Contact.findByIdAndUpdate(
            contact._id,
            { $inc: { "members.$[m].unread": createdChats.length } },
            { arrayFilters: [{ "m._id": { $in: receiverIds } }], new: true }
        ).populate(chanelPopulateConfig);

        // Batch populate created chats
        const populatedForwards = await Chat.populate(createdChats, chatPopulateConfig);

        // Broadcast to sender and receivers
        populatedForwards.forEach((populatedForward) => {
            io.to(reqUser.fireBaseId).emit("messageCreted", populatedForward, { id: contact._id });
            receiverUsers.forEach((receiverUser) => {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                io.to(receiverUser.fireBaseId).emit("receiveMessage", populatedForward, { id: contact._id });
            });
        });

        io.to(reqUser.fireBaseId).emit("userUpdated", reqUser);

        res.status(200).json({
            success: true,
            messages: populatedForwards
        });
    } catch (error) {
        console.error("Error creating forward:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/send-contact", checkAuth, upload.none(), async (req, res) => {
    try {
        const { contactId, name, phoneNumber, contactUserId } = req.body;

        if (!contactId || !name || !phoneNumber) {
            return res.status(400).json({ success: false, message: "Missing contactId, name, or phoneNumber" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) return res.status(401).json({ success: false, message: "User not found" });

        const io = req.app.get("io");

        const contactDoc = await Contact.findById(contactId);
        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });

        const allMemberIds = contactDoc.members.map((m) => m._id._id || m._id);
        const receiverIds = allMemberIds.filter((id) => id.toString() !== reqUser._id.toString());

        await ensureContactInMembersContacts(contactDoc, io);

        const contactDetails = {
            name,
            phoneNumber,
        };
        if (contactUserId) {
            contactDetails.Id = contactUserId;
        } else {
            const colors = [
                "#ff9a9e", "#1d8fe1", "#625eb1", "#7918f2", "#4801ff", "#44107a", "#ff1361", "#43e97b", "#38f9d7", "#7b54c9",
                "#2af598", "#009efd", "#c471f5", "#fa71cd", "#00c6fb", "#005bea", "#6e45e2", "#7028e4", "#ff0844", "#92fe9d",
                "#00c9ff", "#b721ff", "#21d4fd", "#5f72bd", "#9b23ea", "#f83600", "#f9d423", "#ff5858", "#f09819", "#4481eb",
                "#04befe", "#ff6b6b", "#ee5a24", "#f0932b", "#f9ca24", "#e84393", "#fd79a8", "#b71540", "#6f1e51", "#ff4d6d",
                "#ff758f", "#ff8fa3", "#ffb3c1", "#e63946", "#d90429", "#ef233c", "#f72585", "#b5179e", "#7209b7", "#560bad",
                "#480ca8", "#3f0712", "#9d0208", "#dc2f02", "#e85d04", "#f48c06", "#faa307", "#ffb703", "#ffc300", "#f67280",
                "#c06c84", "#f8b195", "#ff5252", "#ff7675", "#d63031", "#e84118", "#c23616", "#f39c12", "#e67e22", "#d35400",
                "#ff9f43", "#f0d500", "#ffd32a", "#ffc048", "#ffdd59", "#ffeaa7", "#fdcb6e", "#e17055", "#fab1a0", "#ff793f",
                "#ffb142", "#e15f41", "#f19066", "#f5cd79", "#f7d794", "#f8a5c2", "#f78fb3", "#e77f67", "#6ab04c", "#badc58",
                "#22a6b3", "#7ed6df", "#55efc4", "#00b894", "#81ecec", "#00cec9", "#2ecc71", "#27ae60", "#26de81", "#2bcbba",
                "#1dd1a1", "#10ac84", "#05c46b", "#0be881", "#32ff7e", "#7bed9f", "#a8e6cf", "#dcedc1", "#52b788", "#74c69d",
                "#95d5b2", "#b7e4c7", "#d8f3dc", "#1b4332", "#2d6a4f", "#40916c", "#218c74", "#33d9b2", "#20bf6b", "#30336b",
                "#4834d4", "#0984e3", "#74b9ff", "#3498db", "#2980b9", "#1e3799", "#0c2461", "#0a3d62", "#3c6382", "#60a3bc",
                "#82ccdd", "#079992", "#38ada9", "#4a69bd", "#1e90ff", "#70a1ff", "#54a0ff", "#00d2d3", "#028090", "#0077b6",
                "#0096c7", "#00b4d8", "#48cae4", "#90e0ef", "#ade8f4", "#caf0f8", "#45b6fe", "#37a0ea", "#227093", "#2e86de",
                "#48dbfb", "#0abde3", "#57606f", "#6c5ce7", "#a29bfe", "#8c7ae6", "#4a0e4e", "#7f1d1d", "#311042", "#c084fc",
                "#d8b4fe", "#f3e8ff", "#e9d5ff", "#833ab4", "#8e44ad", "#9b59b6", "#a55eea", "#9c27b0", "#ab47bc", "#ba68c8",
                "#d32f2f", "#7b1fa2", "#5e35b1", "#3949ab", "#1e88e5", "#00acc1", "#00897b", "#43a047", "#7cb342", "#c0ca33",
                "#fdd835", "#ffb300", "#fb8c00", "#f4511e", "#6d4c41", "#757575", "#546e7a", "#485563", "#29323c", "#1e272e",
                "#2f3542", "#111111", "#2c3e50", "#34495e", "#7f8c8d", "#95a5a6", "#bdc3c7", "#ecf0f1", "#1abc9c", "#16a085",
                "#d1ccc0", "#f7f1e3", "#341f97", "#2c2c54", "#474787", "#aaa69d", "#d1d8e0", "#a5b1c2", "#778ca3", "#4b6584",
                "#2f3640", "#353b48", "#718093", "#7f8fa6"
            ];
            contactDetails.color = colors[Math.floor(Math.random() * colors.length)];
        }

        const newMessage = await Chat.create({
            sender: reqUser._id,
            content: "Contact",
            delivered: false,
            recievers: receiverIds,
            forContact: contactDoc._id,
            chatType: "contact",
            seenBy: [reqUser._id],
            contactDetails,
        });

        await newMessage.populate(chatPopulateConfig);

        // Update contact lastMessage
        contactDoc.lastMessage = newMessage._id;
        contactDoc.lastMessageTime = newMessage.time;
        await contactDoc.save();

        // Increment unread for receivers
        await Contact.findByIdAndUpdate(
            contactDoc._id,
            { $inc: { "members.$[m].unread": 1 } },
            {
                arrayFilters: [{ "m._id": { $in: receiverIds } }],
                new: true,
            }
        );

        const updatedContact = await Contact.findById(contactDoc._id).populate(chanelPopulateConfig);

        // Emit to sender
        io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contactDoc._id });
        const latestSender = await User.findById(reqUser._id).populate(userPopulateConfig);
        io.to(reqUser.fireBaseId).emit("userUpdated", latestSender);

        // Emit to all receivers
        for (const receiverId of allMemberIds) {
            const receiverUser = await User.findById(receiverId).populate(userPopulateConfig);
            if (receiverUser) {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                io.to(receiverUser.fireBaseId).emit("receiveMessage", newMessage, { id: contactDoc._id });
            }
        }

        // Mark as delivered
        newMessage.delivered = true;
        await newMessage.save();

        res.status(200).json({ success: true, message: newMessage });
    } catch (error) {
        console.error("Error sending contact:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/forward-one-media", checkAuth, async (req, res) => {
    try {

        const { contactId, messageId, mediaType, media } = req.body;

        if (!contactId || !contactId.length || !messageId || !mediaType || !media) {
            return res.status(400).json({ success: false, message: "Missing contactId or messageIds or other details" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);
        const io = req.app.get("io");


        const validMessageId = mongoose.Types.ObjectId.isValid(messageId);

        if (!validMessageId) {
            return res.status(400).json({ success: false, message: "Cannot forward a message that hasn't finished sending." });
        }


        // Fetch the updated messages to copy their content
        const originalMessage = await Chat.findById(messageId);
        const contact = await Contact.findById(contactId);
        if (!contact)
            return res.status(404).json({ success: false, message: "Contact not found" });

        const memberIds = contact.members.map((m) => m._id._id || m._id);
        // Keep the exact original forwardedFrom if it was already a forwarded message
        let fwdFromId = originalMessage.sender;
        if (originalMessage.ForwardedDetails && originalMessage.ForwardedDetails.isForwarded) {
            fwdFromId = originalMessage.ForwardedDetails.forwardedFrom;
        }
        const getContent = () => {
            if (mediaType === "video") {
                return "video";

            }
            if (mediaType === "image") {
                return "image";

            }
            if (mediaType === "document") {
                return media.name;

            }
        }
        const forward = await Chat.create({
            sender: reqUser._id,
            content: getContent(),
            chatType: originalMessage.chatType,
            forContact: contact._id,
            recievers: memberIds,
            seenBy: [reqUser._id],
            delivered: false,
            documents: mediaType === "document" ? [media] : null,
            images: mediaType === "image" ? [media] : null,
            videos: mediaType === "video" ? [media] : null,
            caption: originalMessage.caption,
            ForwardedDetails: {
                isForwarded: true,
                forwardedFrom: fwdFromId,
                forwardedMessage: originalMessage._id
            },

        });
        await Chat.findByIdAndUpdate(originalMessage._id, {
            $set: { "isUsedTo.forward": true },
            $addToSet: { "isUsedTo.forwardIds": forward._id }
        });

        // Update contact last message
        contact.lastMessage = forward._id;
        contact.lastMessageTime = forward.time;
        await contact.save();
        const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
        await ensureContactInMembersContacts(contact, io);
        const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
            {
                arrayFilters: [{ "m._id": { $in: receiverIds } }],
                new: true,
            }).populate(chanelPopulateConfig);


        const populatedForward = await Chat.findById(forward._id).populate(chatPopulateConfig)

        // Broadcast back to sender
        io.to(reqUser.fireBaseId).emit("messageCreted", populatedForward, { id: contact._id });
        // Broadcast to receivers
        for (const receiverId of memberIds) {
            const receiverUser = await User.findById(receiverId);
            if (receiverUser) {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                io.to(receiverUser.fireBaseId).emit("receiveMessage", populatedForward, { id: contact._id });
            }
        }

        // Emit userUpdated for sender (per contact update)
        io.to(reqUser.fireBaseId).emit("userUpdated", reqUser);


        res.status(200).json({
            success: true,
            message: populatedForward
        });
    } catch (error) {
        console.error("Error creating forward:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/forward-multiple-media", checkAuth, async (req, res) => {
    try {

        const { contactId, messageData, } = req.body;

        if (!contactId || !contactId.length || !messageData) {
            return res.status(400).json({ success: false, message: "Missing contactId or messageIds or other details" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);
        const io = req.app.get("io");


        const validMessageIds = messageData.filter((msg) => mongoose.Types.ObjectId.isValid(msg._id));

        if (validMessageIds.length === 0) {
            return res.status(400).json({ success: false, message: "Cannot forward a message that hasn't finished sending." });
        }
        // Fetch the updated messages to copy their content
        const fetchedMessages = await Chat.find({ _id: { $in: validMessageIds } });

        // Preserve exact order of validMessageIds as requested by user
        const originalMessages = validMessageIds
            .map(id => fetchedMessages.find(m => m._id.toString() === id.toString()))
            .filter(Boolean);

        const forwardedMessages = [];
        const contact = await Contact.findById(contactId);
        if (!contact)
            return res.status(404).json({ success: false, message: "Contact not found" });

        const isChannel = contact.contactType === "channel";
        const isGroup = contact.contactType === "group";
        const memberIds = contact.members.map((m) => m._id._id || m._id);

        const baseTime = Date.now();
        let timeOffset = 0;

        for (const originalMsg of originalMessages) {
            // Keep the exact original forwardedFrom if it was already a forwarded message
            let fwdFromId = originalMsg.sender;
            if (originalMsg.ForwardedDetails && originalMsg.ForwardedDetails.isForwarded) {
                fwdFromId = originalMsg.ForwardedDetails.forwardedFrom;
            }
            const msgData = messageData.find((msg) => msg._id.toString() === originalMsg._id.toString());
            const forward = await Chat.create({
                sender: reqUser._id,
                content: originalMsg.content,
                chatType: originalMsg.chatType,
                forContact: contact._id,
                recievers: memberIds,
                seenBy: [reqUser._id],
                delivered: false,
                documents: msgData.documents || [],
                images: msgData.images || [],
                videos: msgData.videos || [],
                caption: msgData.caption || "",
                ForwardedDetails: {
                    isForwarded: true,
                    forwardedFrom: fwdFromId,
                    forwardedMessage: originalMsg._id
                },
                time: new Date(baseTime + timeOffset),
            });
            timeOffset += 10;
            await Chat.findByIdAndUpdate(originalMsg._id, {
                $set: { "isUsedTo.forward": true },
                $addToSet: { "isUsedTo.forwardIds": forward._id }
            });

            // Update contact last message
            contact.lastMessage = forward._id;
            contact.lastMessageTime = forward.time;
            await contact.save();
            const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contact, io);
            const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }).populate(chanelPopulateConfig);


            const populatedForward = await Chat.findById(forward._id).populate(chatPopulateConfig);
            forwardedMessages.push(populatedForward);

            // Broadcast back to sender
            io.to(reqUser.fireBaseId).emit("messageCreted", populatedForward, { id: contact._id });
            // Broadcast to receivers
            for (const receiverId of memberIds) {
                const receiverUser = await User.findById(receiverId);
                if (receiverUser) {
                    io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                    io.to(receiverUser.fireBaseId).emit("receiveMessage", populatedForward, { id: contact._id });
                }
            }
        }

        io.to(reqUser.fireBaseId).emit("userUpdated", reqUser);
        res.status(200).json({
            success: true,
            message: forwardedMessages
        });
    } catch (error) {
        console.error("Error creating forward:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/forward-selected-media", checkAuth, async (req, res) => {
    try {
        const { contactId, messageData } = req.body;

        if (!contactId || !contactId.length || !messageData) {
            return res.status(400).json({ success: false, message: "Missing contactId or messageIds or other details" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);
        const io = req.app.get("io");

        const validMessageIds = messageData
            .filter((msg) => mongoose.Types.ObjectId.isValid(msg._id))
            .map((msg) => msg._id);

        if (validMessageIds.length === 0) {
            return res.status(400).json({ success: false, message: "Cannot forward a message that hasn't finished sending." });
        }

        // Fetch the updated messages to copy their content
        const fetchedMessages = await Chat.find({ _id: { $in: validMessageIds } });

        // Preserve exact order of validMessageIds as requested by user
        const originalMessages = validMessageIds
            .map(id => fetchedMessages.find(m => m._id.toString() === id.toString()))
            .filter(Boolean);

        const contact = await Contact.findById(contactId);
        if (!contact)
            return res.status(404).json({ success: false, message: "Contact not found" });
        const memberIds = contact.members.map((m) => m._id._id || m._id);

        const baseTime = Date.now();
        let timeOffset = 0;

        // 1. Prepare chat documents for bulk insert
        const newChatsToInsert = originalMessages.map((originalMsg) => {
            let fwdFromId = originalMsg.sender;
            if (originalMsg.ForwardedDetails && originalMsg.ForwardedDetails.isForwarded) {
                fwdFromId = originalMsg.ForwardedDetails.forwardedFrom;
            }
            const msgData = messageData.find((msg) => msg._id.toString() === originalMsg._id.toString());

            const chatDoc = {
                sender: reqUser._id,
                content: msgData.type,
                chatType: msgData.type,
                forContact: contact._id,
                recievers: memberIds,
                seenBy: [reqUser._id],
                delivered: false,
                documents: msgData.type == "document" ? [msgData.media] : [],
                images: msgData.type == "image" ? [msgData.media] : [],
                videos: msgData.type == "video" ? [msgData.media] : [],
                caption: msgData.caption || "",
                ForwardedDetails: {
                    isForwarded: true,
                    forwardedFrom: fwdFromId,
                    forwardedMessage: originalMsg._id
                },
                time: new Date(baseTime + timeOffset),
            };
            timeOffset += 10;
            return chatDoc;
        });

        // 2. Insert all new chats at once
        const insertedChats = await Chat.insertMany(newChatsToInsert);
        const insertedIds = insertedChats.map(c => c._id);

        // 3. Update original messages using bulkWrite
        const bulkWriteOps = originalMessages.map((originalMsg, idx) => ({
            updateOne: {
                filter: { _id: originalMsg._id },
                update: {
                    $set: { "isUsedTo.forward": true },
                    $addToSet: { "isUsedTo.forwardIds": insertedChats[idx]._id }
                }
            }
        }));
        if (bulkWriteOps.length > 0) {
            await Chat.bulkWrite(bulkWriteOps);
        }

        // 4. Update contact (last message and unread counts) ONCE
        const lastForward = insertedChats[insertedChats.length - 1];
        const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
        
        await ensureContactInMembersContacts(contact, io);
        
        const updatedContact = await Contact.findByIdAndUpdate(
            contact._id, 
            { 
                $inc: { "members.$[m].unread": insertedChats.length },
                $set: { lastMessage: lastForward._id, lastMessageTime: lastForward.time }
            },
            {
                arrayFilters: [{ "m._id": { $in: receiverIds } }],
                new: true,
            }
        ).populate(chanelPopulateConfig);

        // 5. Populate all forwarded messages at once
        const populatedForwards = await Chat.find({ _id: { $in: insertedIds } }).populate(chatPopulateConfig);
        populatedForwards.sort((a, b) => new Date(a.time) - new Date(b.time));

        // 6. Fetch all receiver Users at once for socket broadcasting
        const allUsers = await User.find({ _id: { $in: memberIds } });
        const userMap = {};
        allUsers.forEach(u => userMap[u._id.toString()] = u);

        // 7. Broadcast via sockets
        for (const populatedForward of populatedForwards) {
            io.to(reqUser.fireBaseId).emit("messageCreted", populatedForward, { id: contact._id });
            for (const receiverId of memberIds) {
                const receiverUser = userMap[receiverId.toString()];
                if (receiverUser) {
                    io.to(receiverUser.fireBaseId).emit("receiveMessage", populatedForward, { id: contact._id });
                }
            }
        }
        
        for (const receiverId of memberIds) {
            const receiverUser = userMap[receiverId.toString()];
            if (receiverUser) {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
            }
        }

        io.to(reqUser.fireBaseId).emit("userUpdated", reqUser);

        res.status(200).json({
            success: true,
            message: populatedForwards
        });
    } catch (error) {
        console.error("Error creating forward:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});

// ── POST /chat/send-text ─────────────────────────────────────────────────────
// Unified text message sender for person, group, and channel
router.post("/send-text", checkAuth, upload.none(), async (req, res) => {
    try {
        const { contactId, content, replyDetails } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ success: false, message: "Message content is required" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) return res.status(401).json({ success: false, message: "User not found" });

        const io = req.app.get("io");

        const contactDoc = await Contact.findById(contactId);
        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });

        const isChannel = contactDoc.contactType === "channel";
        const isGroup = contactDoc.contactType === "group";
        const isPerson = contactDoc.contactType === "person";

        // Build member IDs (exclude sender for receivers)
        const allMemberIds = contactDoc.members.map((m) => m._id._id || m._id);
        const receiverIds = allMemberIds.filter((id) => id.toString() !== reqUser._id.toString());
        await ensureContactInMembersContacts(contactDoc, io);
        // Determine chatType
        let chatType = "person";
        if (isChannel) chatType = "channel";
        else if (replyDetails) chatType = "reply";

        const newMessage = await Chat.create({
            sender: reqUser._id,
            content: content,
            delivered: false,
            recievers: receiverIds,
            forContact: contactDoc._id,
            chatType,
            seenBy: [reqUser._id],
            ...(replyDetails && { replyDetails }),
        });

        if (replyDetails && replyDetails.repliedMessage) {
            await Chat.findByIdAndUpdate(replyDetails.repliedMessage, { "isUsedTo.reply": true });
        }

        await newMessage.populate(chatPopulateConfig);

        // Update contact lastMessage
        contactDoc.lastMessage = newMessage._id;
        contactDoc.lastMessageTime = newMessage.time;
        await contactDoc.save();

        // Increment unread for receivers
        await Contact.findByIdAndUpdate(
            contactDoc._id,
            { $inc: { "members.$[m].unread": 1 } },
            {
                arrayFilters: [{ "m._id": { $in: receiverIds } }],
                new: true,
            }
        );

        // Populate the contact for broadcasting

        const updatedContact = await Contact.findById(contactDoc._id).populate(chanelPopulateConfig);

        // Emit to sender
        io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contactDoc._id });
        const latestSender = await User.findById(reqUser._id).populate(userPopulateConfig);
        io.to(reqUser.fireBaseId).emit("userUpdated", latestSender);

        // Emit to all receivers
        for (const receiverId of allMemberIds) {
            const receiverUser = await User.findById(receiverId).populate(userPopulateConfig);


            if (receiverUser) {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                io.to(receiverUser.fireBaseId).emit("receiveMessage", newMessage, { id: contactDoc._id });
            }
        }

        // Mark as delivered
        newMessage.delivered = true;
        await newMessage.save();

        res.status(200).json({ success: true, message: newMessage });
    } catch (error) {
        console.error("Error in send-text:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post("/send-location", checkAuth, upload.none(), async (req, res) => {


    try {
        const { contactId, location } = req.body;
        if (!location) {
            return res.status(400).json({ success: false, message: "location is required" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) return res.status(401).json({ success: false, message: "User not found" });

        const io = req.app.get("io");

        const contactDoc = await Contact.findById(contactId);
        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });
        const isPerson = contactDoc.contactType === "person";

        // Build member IDs (exclude sender for receivers)
        const allMemberIds = contactDoc.members.map((m) => m._id._id || m._id);
        const receiverIds = allMemberIds.filter((id) => id.toString() !== reqUser._id.toString());
        await ensureContactInMembersContacts(contactDoc, io);


        const newMessage = await Chat.create({
            sender: reqUser._id,
            content: "Location",
            location: location,
            delivered: false,
            recievers: receiverIds,
            forContact: contactDoc._id,
            chatType: "location",
            seenBy: [reqUser._id],
            locationDetails: {
                coordinates: [location.longitude, location.latitude],
                address: location.address
            }

        });
        await newMessage.populate(chatPopulateConfig);

        // Update contact lastMessage
        contactDoc.lastMessage = newMessage._id;
        contactDoc.lastMessageTime = newMessage.time;
        await contactDoc.save();

        // Increment unread for receivers
        await Contact.findByIdAndUpdate(
            contactDoc._id,
            { $inc: { "members.$[m].unread": 1 } },
            {
                arrayFilters: [{ "m._id": { $in: receiverIds } }],
                new: true,
            }
        );

        // Populate the contact for broadcasting

        const updatedContact = await Contact.findById(contactDoc._id).populate(chanelPopulateConfig);

        // Emit to sender
        io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contactDoc._id });
        const latestSender = await User.findById(reqUser._id).populate(userPopulateConfig);
        io.to(reqUser.fireBaseId).emit("userUpdated", latestSender);

        // Emit to all receivers
        for (const receiverId of allMemberIds) {
            const receiverUser = await User.findById(receiverId).populate(userPopulateConfig);


            if (receiverUser) {
                io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                io.to(receiverUser.fireBaseId).emit("receiveMessage", newMessage, { id: contactDoc._id });
            }
        }

        // Mark as delivered
        newMessage.delivered = true;
        await newMessage.save();

        res.status(200).json({ success: true, message: newMessage });
    } catch (error) {
        console.error("Error in send-text:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});
router.post('/send-qr-image', checkAuth, upload.array('images'), uploadChatImages, async (req, res) => {
    try {

        const { contactIds, images } = req.body;

        if (!contactIds) {
            return res.status(400).json({ success: false, message: "contactIds is required" });
        }
        if (!images) {
            return res.status(400).json({ success: false, message: "image is required" });
        }
        // 1. Validate the file upload


        // Parse the targetReceivers array if it comes as a stringified JSON from FormData
        const contactIdsArray = Array.isArray(contactIds)
            ? contactIds
            : JSON.parse(contactIds);
        const io = req.app.get("io");
        // 2. Prepare the Image Object based exactly on your schema
        const imageId = new mongoose.Types.ObjectId();
        const imageObject = {
            _id: imageId,
            url: images[0].url, // Cloudinary URL provided by Multer-Storage-Cloudinary
            name: images[0].name || "image",
            cloudinaryPublicId: images[0].cloudinaryPublicId // The public ID from Cloudinary
        };
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        // 3. Map over the receivers and create an array of Chat documents
        let lastcontact;
        for (const contactid of contactIdsArray) {
            const contactDoc = await Contact.findById(contactid);
            if (!contactDoc) continue;
            const allMemberIds = contactDoc.members.map((m) => m._id._id || m._id);
            const receiverIds = allMemberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contactDoc, io);
            const newMessage = await Chat.create({
                forContact: contactDoc._id,
                chatType: "image",
                sender: reqUser._id,
                recievers: receiverIds,
                content: "photo",
                images: [imageObject],

                delivered: false,
                seenBy: [reqUser._id],
            });
            await newMessage.populate(chatPopulateConfig);

            // Update contact lastMessage
            contactDoc.lastMessage = newMessage._id;
            contactDoc.lastMessageTime = newMessage.time;
            await contactDoc.save();

            // Increment unread for receivers
            await Contact.findByIdAndUpdate(
                contactDoc._id,
                { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }
            );

            // Populate the contact for broadcasting

            const updatedContact = await Contact.findById(contactDoc._id).populate(chanelPopulateConfig);

            // Emit to sender
            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contactDoc._id });
            const latestSender = await User.findById(reqUser._id).populate(userPopulateConfig);
            io.to(reqUser.fireBaseId).emit("userUpdated", latestSender);

            // Emit to all receivers
            for (const receiverId of allMemberIds) {
                const receiverUser = await User.findById(receiverId).populate(userPopulateConfig);


                if (receiverUser) {
                    io.to(receiverUser.fireBaseId).emit("contactUpdated", updatedContact);
                    io.to(receiverUser.fireBaseId).emit("receiveMessage", newMessage, { id: contactDoc._id });
                }
            }

            // Mark as delivered
            newMessage.delivered = true;
            await newMessage.save();
            lastcontact = updatedContact;

        }


        return res.status(200).json({
            success: true,
            message: "Image sent to all users!",
            data: lastcontact
        });

    } catch (error) {
        console.error("Bulk image send error:", error);
        return res.status(500).json({ error: "Failed to send images" });
    }
});

// ── POST /chat/delete ────────────────────────────────────────────────────────
router.post("/delete", checkAuth, upload.none(), async (req, res) => {
    try {
        const { chatId, contactId } = req.body;
        if (!chatId || !contactId) {
            return res.status(400).json({ success: false, message: "Missing chatId or contactId" });
        }

        if (!mongoose.Types.ObjectId.isValid(chatId)) {
            return res.status(400).json({ success: false, message: "Cannot delete a message that hasn't finished sending." });
        }

        const [contactDoc, messageToDelete, reqUser] = await Promise.all([
            Contact.findById(contactId),
            Chat.findById(chatId),
            User.findOne({ fireBaseId: req.user.uid }).select("fireBaseId")
        ]);

        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });
        if (!messageToDelete) return res.status(404).json({ success: false, message: "Message not found" });
        const type = messageToDelete.chatType;

        await DeletedMessage.create({ messageId: chatId, forContact: contactId });
        await Chat.findByIdAndDelete(chatId);

        const latestChat = await Chat.findOne({
            forContact: contactId,
            isDeleted: { $ne: true }
        }).sort({ time: -1 });

        contactDoc.lastMessage = latestChat ? latestChat._id : null;
        contactDoc.lastMessageTime = latestChat ? latestChat.time : null;
        await contactDoc.save();

        const messages = await Chat.find({
            forContact: contactId,
            isDeleted: { $ne: true }
        }).populate(chatPopulateConfig);

        const io = req.app.get("io");
        const memberUsers = await User.find({ _id: { $in: contactDoc.members } }).select("fireBaseId");

        for (const memberUser of memberUsers) {
            io.to(memberUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
        }
        if (reqUser) {
            io.to(reqUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
        }

        res.status(200).json({ success: true });

        (async () => {
            try {
                if (type === "image" && messageToDelete.images) {
                    for (const image of messageToDelete.images) {
                        const isImageUsed = await Chat.findOne({ "images._id": image._id });
                        if (!isImageUsed && image.cloudinaryPublicId) {
                            await cloudinary.uploader.destroy(image.cloudinaryPublicId, { resource_type: "image" });
                        }
                    }
                } else if (type === "video" && messageToDelete.videos) {
                    for (const video of messageToDelete.videos) {
                        const isVideoUsed = await Chat.findOne({ "videos._id": video._id });
                        if (!isVideoUsed && video.cloudinaryPublicId) {
                            await cloudinary.uploader.destroy(video.cloudinaryPublicId, { resource_type: "video" });
                        }
                    }
                } else if (type === "document" && messageToDelete.documents) {
                    for (const doc of messageToDelete.documents) {
                        const isDocUsed = await Chat.findOne({ "documents._id": doc._id });
                        if (!isDocUsed && doc.cloudinaryPublicId) {
                            await cloudinary.uploader.destroy(doc.cloudinaryPublicId, { resource_type: "raw" });
                        }
                    }
                }
            } catch (err) {
                console.error("Background Cloudinary cleanup error:", err);
            }
        })();
    } catch (error) {
        console.error("Error deleting message:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});


// ── POST /chat/reaction ──────────────────────────────────────────────────────
router.post("/reaction", checkAuth, upload.none(), async (req, res) => {
    try {
        const { chatId, contactId, reaction } = req.body;
        if (!chatId || !contactId || !reaction) {
            return res.status(400).json({ success: false, message: "Missing required fields" });
        }

        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        if (!reqUser) return res.status(401).json({ success: false, message: "User not found" });

        const messageToUpdate = await Chat.findById(chatId);
        if (!messageToUpdate) return res.status(404).json({ success: false, message: "Message not found" });

        const contactDoc = await Contact.findById(contactId);
        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });

        const existingUserReactionIndex = messageToUpdate.reactions.findIndex(
            (r) => r.user.toString() === reqUser._id.toString()
        );

        if (existingUserReactionIndex > -1) {
            if (messageToUpdate.reactions[existingUserReactionIndex].reaction === reaction) {
                // Same reaction clicked again, remove it
                messageToUpdate.reactions.splice(existingUserReactionIndex, 1);
            } else {
                // Different reaction clicked, update the existing one
                messageToUpdate.reactions[existingUserReactionIndex].reaction = reaction;
            }
        } else {
            // New reaction from this user
            messageToUpdate.reactions.push({ reaction, user: reqUser._id });
        }

        await messageToUpdate.save();

        const populatedMessage = await Chat.findById(chatId).populate(chatPopulateConfig);
        const io = req.app.get("io");

        const messages = await Chat.find({
            forContact: contactId,
            isDeleted: { $ne: true }
        }).populate(chatPopulateConfig);

        const memberIds = contactDoc.members.map((m) => m._id);
        const memberUsers = await User.find({ _id: { $in: memberIds } }).populate(userPopulateConfig);

        for (const memberUser of memberUsers) {
            io.to(memberUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
        }
        io.to(reqUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });

        res.status(200).json({ success: true, message: populatedMessage });
    } catch (error) {
        console.error("Error toggling reaction:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});

// ── POST /chat/delete-multiple ───────────────────────────────────────────────
router.post("/delete-multiple", checkAuth, upload.none(), async (req, res) => {
    try {
        const { chatIds, contactId } = req.body;
        if (!chatIds || !contactId) {
            return res.status(400).json({ success: false, message: "Missing chatIds or contactId" });
        }

        const chatIdsArray = Array.isArray(chatIds) ? chatIds : chatIds.split(",");
        const validIds = chatIdsArray.filter(id => mongoose.Types.ObjectId.isValid(id));
        if (validIds.length === 0) {
            return res.status(400).json({ success: false, message: "No valid message IDs provided." });
        }

        const contactDoc = await Contact.findById(contactId);
        if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });

        const messagesToDelete = await Chat.find({ _id: { $in: validIds } });
        if (!messagesToDelete.length) return res.status(404).json({ success: false, message: "Messages not found" });

        // Record deleted messages tombstones for offline sync
        const deletedRecords = validIds.map(id => ({
            messageId: id.toString(),
            forContact: contactId
        }));
        await DeletedMessage.insertMany(deletedRecords);

        // Delete all messages from DB first
        await Chat.deleteMany({ _id: { $in: validIds } });

        // Update contact lastMessage
        const latestChat = await Chat.findOne({
            forContact: contactId,
            isDeleted: { $ne: true }
        }).sort({ time: -1 });

        contactDoc.lastMessage = latestChat ? latestChat._id : null;
        contactDoc.lastMessageTime = latestChat ? latestChat.time : null;
        await contactDoc.save();

        // Broadcast updated message list to all members
        const messages = await Chat.find({
            forContact: contactId,
            isDeleted: { $ne: true }
        }).populate(chatPopulateConfig);

        const io = req.app.get("io");
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const memberIds = contactDoc.members.map((m) => m._id);
        const memberUsers = await User.find({ _id: { $in: memberIds } }).populate(userPopulateConfig);

        for (const memberUser of memberUsers) {
            io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
            io.to(memberUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
        }
        io.to(reqUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });

        // Cleanup Cloudinary media for each deleted message
        for (const message of messagesToDelete) {
            const type = message.chatType;

            if (type === "image") {
                for (const image of message.images) {
                    const isImageUsed = await Chat.findOne({ "images.cloudinaryPublicId": image.cloudinaryPublicId });
                    if (!isImageUsed) {
                        await cloudinary.uploader.destroy(image.cloudinaryPublicId, { resource_type: "image" });
                    }
                }
            }
            if (type === "video") {
                for (const video of message.videos) {
                    const isVideoUsed = await Chat.findOne({ "videos.cloudinaryPublicId": video.cloudinaryPublicId });
                    if (!isVideoUsed) {
                        await cloudinary.uploader.destroy(video.cloudinaryPublicId, { resource_type: "video" });
                    }
                }
            }
            if (type === "document") {
                for (const doc of message.documents) {
                    const isDocUsed = await Chat.findOne({ "documents.cloudinaryPublicId": doc.cloudinaryPublicId });
                    if (!isDocUsed) {
                        await cloudinary.uploader.destroy(doc.cloudinaryPublicId, { resource_type: "raw" });
                    }
                }
            }
        }

        res.status(200).json({ success: true });
    } catch (error) {
        console.error("Error deleting multiple messages:", error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
});

router.post(
    "/delete-selected-media",
    checkAuth,
    async (req, res) => {

        try {
            const { contactId, messageData } = req.body;
            const validMessageIds = messageData.filter((msg) => mongoose.Types.ObjectId.isValid(msg.msg._id));

            if (validMessageIds.length === 0) {
                return res.status(400).json({ success: false, message: "Cannot delete a message that hasn't finished sending." });
            }
            const messageIds = messageData.map((m) => m.msg._id);
            const messages = await Chat.find({ _id: { $in: messageIds } });
            if (!messages.length) return res.status(404).json({ success: false, message: "Message not found" });

            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const contactDoc = await Contact.findById(contactId);
            const memberIds = contactDoc.members.map((m) => m._id);
            const io = req.app.get("io");
            let deleteItemData = []
            const memberUsers = await User.find({ _id: { $in: memberIds } }).populate(userPopulateConfig);
            for (const message of messages) {
                const type = message.chatType; // "image", "video", "document"
                const arrayName = type + "s"; // "images", "videos", "documents"

                const msgDataItem = messageData.find((m) => m.msg._id.toString() === message._id.toString());
                if (!msgDataItem) continue;

                const fileId = msgDataItem.mediaItemId;

                // Ensure the array exists on the message
                if (!message[arrayName]) continue;

                // Ensure the specific file is actually in the message
                const isInMessege = message[arrayName].some((file) => file._id.toString() === fileId.toString());
                if (!isInMessege) continue;

                // Find the media object before any modification so we can delete from Cloudinary later
                const mediaItemData = message[arrayName].find((item) => item._id.toString() === fileId.toString());
                const isLast = message[arrayName].length === 1;

                if (isLast) {
                    // 1. Delete the entire message and record tombstone
                    await DeletedMessage.create({ messageId: message._id.toString(), forContact: contactId });
                    await Chat.findByIdAndDelete(message._id);
                    const latestChat = await Chat.findOne({
                        forContact: contactId,
                        isDeleted: { $ne: true }
                    }).sort({ time: -1 });

                    contactDoc.lastMessage = latestChat ? latestChat._id : null;
                    contactDoc.lastMessageTime = latestChat ? latestChat.time : null;
                    await contactDoc.save();

                    // 2. Broadcast updated message list to all members
                    const updatedMessages = await Chat.find({
                        forContact: contactId,
                        isDeleted: { $ne: true }
                    }).populate(chatPopulateConfig);

                    for (const memberUser of memberUsers) {
                        io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
                        io.to(memberUser.fireBaseId).emit("messageUpdated", updatedMessages, { id: contactDoc._id });
                    }
                    io.to(reqUser.fireBaseId).emit("messageUpdated", updatedMessages, { id: contactDoc._id });
                } else {
                    // 1. Pull just the specific media item from the message array
                    const upMessege = await Chat.findByIdAndUpdate(
                        message._id,
                        { $pull: { [arrayName]: { _id: fileId } } },
                        { new: true }
                    ).populate(chatPopulateConfig);

                    // 2. Broadcast the individual message update to all members
                    io.to(reqUser.fireBaseId).emit("messageUp", upMessege, { id: contactDoc._id });
                    for (const memberUser of memberUsers) {
                        io.to(memberUser.fireBaseId).emit("messageUp", upMessege, { id: contactDoc._id });
                    }
                }

                // 3. Delete from Cloudinary if not used anywhere else
                if (mediaItemData) {
                    const isMediaUsed = await Chat.findOne({ [`${arrayName}._id`]: mediaItemData._id });

                    if (!isMediaUsed) {
                        const publicId = mediaItemData.cloudinaryPublicId || mediaItemData.public_id;
                        const resourceType = type === "image" ? "image" : (type === "video" ? "video" : "raw");
                        if (publicId) {
                            await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
                        }
                    } else {

                    }
                }
            }

            res.status(200).json({ success: true, message: "Deleted Sucessfully" });
        } catch (error) {
            console.error("Error deleting selected media documents:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);
// ── Media upload routes for group & person chats ─────────────────────────────

router.post(
    "/send-images",
    checkAuth,
    upload.array("images"),
    uploadChatImages,
    async (req, res) => {
        try {


            const { contactId, caption } = req.body;
            const contact = await Contact.findById(contactId);
            if (!contact) return res.status(404).json({ success: false, message: "Contact not found" });

            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const isGroup = contact.contactType === "group";
            const isChannel = contact.contactType === "channel";
            const memberIds = contact.members.map((m) => m._id._id || m._id);
            const images = req.body.images; // [{url, name}, ...]

            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: images.length > 1 ? "album" : "photo",
                chatType: "image",
                images,
                delivered: false,
                recievers: memberIds,
                forContact: contact._id,
                caption: caption || "",
                seenBy: [reqUser._id],
            });

            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");

            // Emit to sender
            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contact._id });

            // Update contact last message
            contact.lastMessage = newMessage._id;
            contact.lastMessageTime = newMessage.time;
            await contact.save();

            const populateConfig = isGroup ? groupPopulateConfig : isChannel ? chanelPopulateConfig : chanelPopulateConfig;
            const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contact, io);
            const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }).populate(chanelPopulateConfig);


            // Broadcast to members
            for (const memberId of memberIds) {
                const memberUser = await User.findById(memberId).populate(userPopulateConfig);
                if (memberUser) {
                    if (isGroup) {
                        io.to(memberUser.fireBaseId).emit("groupUpdated", updatedContact);
                    } else if (isChannel) {
                        io.to(memberUser.fireBaseId).emit("channelUpdated", updatedContact);
                    } else {
                        io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
                    }
                    io.to(memberUser.fireBaseId).emit("receiveMessage", newMessage, { id: contact._id });
                }
            }

            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            console.error("Error sending images:", error);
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
            const contact = await Contact.findById(contactId);
            if (!contact) return res.status(404).json({ success: false, message: "Contact not found" });

            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const isGroup = contact.contactType === "group";
            const isChannel = contact.contactType === "channel";
            const memberIds = contact.members.map((m) => m._id._id || m._id);
            const videos = req.body.videos;

            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: videos.length > 1 ? "album" : "video",
                chatType: "video",
                videos,
                delivered: false,
                recievers: memberIds,
                forContact: contact._id,
                caption: caption || "",
                seenBy: [reqUser._id],
            });

            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");

            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contact._id });

            contact.lastMessage = newMessage._id;
            contact.lastMessageTime = newMessage.time;
            await contact.save();

            const populateConfig = isGroup ? groupPopulateConfig : isChannel ? chanelPopulateConfig : chanelPopulateConfig;
            const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contact, io);
            const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }).populate(populateConfig);


            for (const memberId of memberIds) {
                const memberUser = await User.findById(memberId).populate(userPopulateConfig);
                if (memberUser) {
                    if (isGroup) {
                        io.to(memberUser.fireBaseId).emit("groupUpdated", updatedContact);
                    } else if (isChannel) {
                        io.to(memberUser.fireBaseId).emit("channelUpdated", updatedContact);
                    } else {
                        io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
                    }
                    io.to(memberUser.fireBaseId).emit("receiveMessage", newMessage, { id: contact._id });
                }
            }

            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            console.error("Error sending videos:", error);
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
            const contact = await Contact.findById(contactId);
            if (!contact) return res.status(404).json({ success: false, message: "Contact not found" });

            const reqUser = await User.findOne({ fireBaseId: req.user.uid });
            const isGroup = contact.contactType === "group";
            const isChannel = contact.contactType === "channel";
            const memberIds = contact.members.map((m) => m._id._id || m._id);
            const document = req.body.document; // [{url, name, size}, ...
            const newMessage = await Chat.create({
                sender: reqUser._id,
                content: document.length > 1 ? `album , ${document[document.length - 1].name}` : document[0].name,
                chatType: "document",
                documents: document,
                delivered: false,
                recievers: memberIds,
                forContact: contact._id,
                caption: caption || "",
                seenBy: [reqUser._id],
            });

            await newMessage.populate(chatPopulateConfig);
            const io = req.app.get("io");

            io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, { id: contact._id });

            contact.lastMessage = newMessage._id;
            contact.lastMessageTime = newMessage.time;
            await contact.save();

            const populateConfig = isGroup ? groupPopulateConfig : isChannel ? chanelPopulateConfig : chanelPopulateConfig;
            const receiverIds = memberIds.filter((id) => id.toString() !== reqUser._id.toString());
            await ensureContactInMembersContacts(contact, io);
            const updatedContact = await Contact.findByIdAndUpdate(contact._id, { $inc: { "members.$[m].unread": 1 } },
                {
                    arrayFilters: [{ "m._id": { $in: receiverIds } }],
                    new: true,
                }).populate(populateConfig);


            for (const memberId of memberIds) {
                const memberUser = await User.findById(memberId).populate(userPopulateConfig);
                if (memberUser) {
                    if (isGroup) {
                        io.to(memberUser.fireBaseId).emit("groupUpdated", updatedContact);
                    } else if (isChannel) {
                        io.to(memberUser.fireBaseId).emit("channelUpdated", updatedContact);
                    } else {
                        io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
                    }
                    io.to(memberUser.fireBaseId).emit("receiveMessage", newMessage, { id: contact._id });
                }
            }
            res.status(200).json({ success: true, message: newMessage });
        } catch (error) {
            console.error("Error sending documents:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);
router.post(
    "/delete-one",
    checkAuth,
    async (req, res) => {
        try {
            const { messageId, contactId, fileId, type } = req.body;

            if (!mongoose.Types.ObjectId.isValid(messageId)) {
                return res.status(400).json({ success: false, message: "Cannot delete a message that hasn't finished sending." });
            }

            const [message, reqUser, contactDoc] = await Promise.all([
                Chat.findById(messageId),
                User.findOne({ fireBaseId: req.user.uid }).select("fireBaseId"),
                Contact.findById(contactId)
            ]);

            if (!message) return res.status(404).json({ success: false, message: "Message not found" });
            if (!contactDoc) return res.status(404).json({ success: false, message: "Contact not found" });

            const isInMessege = message[type]?.some((file) => file._id.toString() === fileId.toString());
            if (!isInMessege) return res.status(200).json({ success: true, message: "File not found" });

            const io = req.app.get("io");
            const isLast = message[type].length === 1;
            const memberUsers = await User.find({ _id: { $in: contactDoc.members } }).select("fireBaseId");

            if (isLast) {
                await DeletedMessage.create({ messageId: message._id.toString(), forContact: contactId });
                await Chat.findByIdAndDelete(message._id);

                const latestChat = await Chat.findOne({
                    forContact: contactId,
                    isDeleted: { $ne: true }
                }).sort({ time: -1 });

                contactDoc.lastMessage = latestChat ? latestChat._id : null;
                contactDoc.lastMessageTime = latestChat ? latestChat.time : null;
                await contactDoc.save();

                const messages = await Chat.find({
                    forContact: contactId,
                    isDeleted: { $ne: true }
                }).populate(chatPopulateConfig);

                if (reqUser) {
                    io.to(reqUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
                }
                for (const memberUser of memberUsers) {
                    io.to(memberUser.fireBaseId).emit("messageUpdated", messages, { id: contactDoc._id });
                }

                res.status(200).json({ success: true });

                (async () => {
                    try {
                        const mediaItems = message[type] || [];
                        const resType = type === "image" ? "image" : type === "video" ? "video" : "raw";
                        for (const item of mediaItems) {
                            const pubId = item.cloudinaryPublicId || item.public_id;
                            if (pubId) {
                                const isUsed = await Chat.findOne({ [`${type}s._id`]: item._id });
                                if (!isUsed) {
                                    await cloudinary.uploader.destroy(pubId, { resource_type: resType });
                                }
                            }
                        }
                    } catch (err) {
                        console.error("Background Cloudinary cleanup error:", err);
                    }
                })();
            } else {
                const upMessege = await Chat.findByIdAndUpdate(message._id, { $pull: { [type]: { _id: fileId } } }, { new: true }).populate(chatPopulateConfig);

                if (reqUser) {
                    io.to(reqUser.fireBaseId).emit("messageUp", upMessege, { id: contactDoc._id });
                }
                for (const memberUser of memberUsers) {
                    io.to(memberUser.fireBaseId).emit("messageUp", upMessege, { id: contactDoc._id });
                }

                res.status(200).json({ success: true, message: "Deleted Sucessfully" });

                (async () => {
                    try {
                        const mediaType = message.chatType;
                        const itemData = message[type]?.find((item) => item._id.toString() === fileId.toString());
                        if (itemData) {
                            const pubId = itemData.cloudinaryPublicId || itemData.public_id;
                            const resType = mediaType === "image" ? "image" : mediaType === "video" ? "video" : "raw";
                            if (pubId) {
                                const isUsed = await Chat.findOne({ [`${type}s._id`]: itemData._id });
                                if (!isUsed) {
                                    await cloudinary.uploader.destroy(pubId, { resource_type: resType });
                                }
                            }
                        }
                    } catch (err) {
                        console.error("Background Cloudinary cleanup error:", err);
                    }
                })();
            }
        } catch (error) {
            console.error("Error deleting single item:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);




// ── POST /chat/sync ──────────────────────────────────────────────────────────
router.post("/sync", checkAuth, upload.none(), async (req, res) => {
    try {
        const { contactId, lastSyncTime } = req.body;
        if (!contactId || !lastSyncTime) {
            return res.status(400).json({ success: false, message: "Missing contactId or lastSyncTime" });
        }

        const lastSyncDate = new Date(lastSyncTime);

        // 1. Fetch new or edited messages updated after lastSyncTime
        const newOrUpdatedMessages = await Chat.find({
            forContact: contactId,
            updatedAt: { $gt: lastSyncDate },
            isDeleted: { $ne: true }
        }).populate(chatPopulateConfig);

        // 2. Fetch IDs of messages deleted after lastSyncTime
        const deletedLogs = await DeletedMessage.find({
            forContact: contactId,
            deletedAt: { $gt: lastSyncDate }
        }).select("messageId");

        const deletedMessageIds = deletedLogs.map(log => log.messageId);

        res.status(200).json({
            success: true,
            newOrUpdatedMessages,
            deletedMessageIds,
            syncTimestamp: new Date().toISOString()
        });
    } catch (e) {
        console.error("Chat sync error:", e);
        res.status(500).json({ success: false, message: "Sync failed", error: e.message });
    }
});

module.exports = router;